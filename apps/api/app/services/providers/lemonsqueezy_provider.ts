import {
  lemonSqueezySetup,
  createCheckout,
  createDiscount,
  cancelSubscription as lsCancelSubscription,
  getCustomer as lsGetCustomer,
  getSubscription as lsGetSubscription,
} from '@lemonsqueezy/lemonsqueezy.js'
import crypto from 'node:crypto'
import app from '@adonisjs/core/services/app'
import env from '#start/env'
import { DateTime } from 'luxon'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type {
  PaymentProvider,
  CheckoutDiscount,
  CheckoutSessionParams,
  CheckoutSessionResult,
  PurchaseCheckoutParams,
  CustomerPortalParams,
  CustomerPortalResult,
  WebhookEvent,
  WebhookResult,
} from '#services/types/payment_provider'
import PaymentCustomer from '#models/payment_customer'
import Price from '#models/price'
import type { WebhookEventClaim } from '#models/processed_webhook_event'
import type { SubscriptionStatus } from '#models/subscription'
import { discountNotSupported, readDiscountRedemption } from '#services/providers/checkout_discount'
import {
  applySubscriptionState,
  endProviderSubscription,
  extendPaidPeriod,
  findProviderSubscription,
  mapProviderStatus,
  parseProviderDate,
  processWebhookEvent,
  provisionSubscription,
  reportPaymentFailure,
} from '#services/providers/subscription_webhook_sync'
import {
  announceInvoicePaid,
  announceSubscriptionCreated,
  announceSubscriptionUpdated,
} from '#services/providers/subscription_announcements'
import { extractLemonSqueezyPurchase } from '#services/plugin_purchases/provider_purchase_extractors'
import { isPurchaseMetadata } from '#services/plugin_purchases/purchase_metadata'
import { pluginPurchaseFulfillmentService } from '#services/plugin_purchases/plugin_purchase_fulfillment_service'
import { extractLemonSqueezyRefund } from '#services/plugin_purchases/provider_refund_extractors'
import { pluginPurchaseRefundService } from '#services/plugin_purchases/plugin_purchase_refund_service'
import { PaymentProviderConfigError, WebhookVerificationError } from '#exceptions/billing_errors'

/**
 * LemonSqueezy webhook payload shape
 */
interface LemonSqueezyWebhookBody {
  meta: {
    event_name: string
    custom_data?: {
      tenant_id?: string
      tier_id?: string
      purchase_price_id?: string
      purchased_by?: string
      discount_code_id?: string
      discount_used_by?: string
    }
  }
  data: {
    id: string
    type: string
    attributes: Record<string, unknown>
  }
}

/** How long a checkout with a discount can be paid */
const DISCOUNT_VALID_FOR = { hours: 24 }

/** Events whose data is the subscription itself */
const SUBSCRIPTION_STATE_EVENTS = new Set([
  'subscription_created',
  'subscription_updated',
  'subscription_cancelled',
  'subscription_resumed',
  'subscription_expired',
])

/**
 * When access ends: the scheduled end of the subscription, or its next renewal
 */
function subscriptionPeriodEnd(attributes: Record<string, unknown>): DateTime | null {
  return parseProviderDate(attributes.ends_at) ?? parseProviderDate(attributes.renews_at)
}

function isPaused(attributes: Record<string, unknown>): boolean {
  // The SDK types name both
  return attributes.status === 'paused' || attributes.status === 'pause'
}

/**
 * Access of a subscription. A pause in "free" mode only stops the payments: the customer keeps
 * the service.
 */
function subscriptionStatus(attributes: Record<string, unknown>): SubscriptionStatus {
  const pause = attributes.pause as { mode?: string } | null | undefined
  if (isPaused(attributes) && pause?.mode === 'free') return 'active'
  return mapProviderStatus('lemonsqueezy', attributes.status as string)
}

/**
 * Build an idempotency key for LemonSqueezy webhooks.
 *
 * LemonSqueezy payload `data.id` identifies the resource (order/subscription),
 * not the webhook delivery event. Using resource IDs for dedupe drops legitimate
 * subsequent events for the same resource (for example repeated
 * `subscription_updated` events). Hashing the raw payload gives a stable key for
 * retries while preserving distinct updates.
 */
function buildLemonSqueezyEventId(rawPayload: string): string {
  const payloadHash = crypto.createHash('sha256').update(rawPayload).digest('hex')
  return `payload_${payloadHash}`
}

export default class LemonSqueezyProvider implements PaymentProvider {
  readonly name = 'lemonsqueezy'
  private storeId: string

  constructor() {
    const apiKey = env.get('LEMONSQUEEZY_API_KEY')
    if (!apiKey) {
      throw new PaymentProviderConfigError('lemonsqueezy', 'LEMONSQUEEZY_API_KEY')
    }

    const storeId = env.get('LEMONSQUEEZY_STORE_ID')
    if (!storeId) {
      throw new PaymentProviderConfigError('lemonsqueezy', 'LEMONSQUEEZY_STORE_ID')
    }

    lemonSqueezySetup({ apiKey })
    this.storeId = storeId
  }

  /**
   * Create a checkout session for subscription
   * Tenant is the billing unit - no user-level subscriptions
   */
  async createCheckoutSession(params: CheckoutSessionParams): Promise<CheckoutSessionResult> {
    const { tenant, priceId, successUrl, metadata, discount } = params

    // Get the price from our database
    const price = await Price.findForProviderOrFail(priceId, this.name)

    if (app.inTest) {
      return { sessionId: 'test_session', url: successUrl }
    }

    const expiresAt = discount ? DateTime.utc().plus(DISCOUNT_VALID_FOR).toISO() : undefined
    const discountCode = discount
      ? await this.createDiscountCode(discount, price.providerPriceId, expiresAt!)
      : undefined

    // LemonSqueezy createCheckout takes (storeId, variantId, options)
    // providerPriceId in our DB maps to the LemonSqueezy variant ID
    const { data, error } = await createCheckout(this.storeId, price.providerPriceId, {
      checkoutData: {
        email: tenant.email,
        discountCode,
        custom: {
          ...metadata,
          tenant_id: String(tenant.tenantId),
          tier_id: String(price.product.tierId),
        },
      },
      checkoutOptions: {
        embed: false,
      },
      productOptions: {
        redirectUrl: successUrl,
      },
      expiresAt,
    })

    if (error) {
      throw new Error(`LemonSqueezy checkout creation failed: ${error.message}`)
    }

    if (!data?.data) {
      throw new Error('Failed to create LemonSqueezy checkout session')
    }

    return {
      sessionId: data.data.id,
      url: data.data.attributes.url as string,
    }
  }

  /**
   * Create a single-use LemonSqueezy discount for the first payment. LemonSqueezy only takes
   * discounts by code: this one is random, so that nobody else can use it.
   */
  private async createDiscountCode(
    discount: CheckoutDiscount,
    variantId: string,
    expiresAt: string
  ): Promise<string> {
    if (!Number.isInteger(discount.value)) {
      throw discountNotSupported('This discount code cannot be used with this payment provider')
    }

    const code = crypto.randomBytes(12).toString('hex').toUpperCase()
    const { error } = await createDiscount({
      storeId: this.storeId,
      variantIds: [variantId],
      isLimitedToProducts: true,
      name: discount.code,
      code,
      amount: discount.value,
      amountType: discount.type,
      duration: 'once',
      isLimitedRedemptions: true,
      maxRedemptions: 1,
      expiresAt,
    })
    if (error) {
      throw new Error(`LemonSqueezy discount creation failed: ${error.message}`)
    }
    return code
  }

  /**
   * Create a one-off purchase checkout (plugin purchasable)
   * providerPriceId maps to a LemonSqueezy variant of a single-payment product.
   */
  async createPurchaseCheckout(params: PurchaseCheckoutParams): Promise<CheckoutSessionResult> {
    const { tenant, providerPriceId, successUrl, cancelUrl, metadata } = params

    if (app.inTest) {
      return { sessionId: 'test_purchase_session', url: successUrl }
    }

    const { data, error } = await createCheckout(this.storeId, providerPriceId, {
      checkoutData: {
        email: tenant.email,
        custom: { ...metadata, cancel_url: cancelUrl },
      },
      checkoutOptions: { embed: false },
      productOptions: { redirectUrl: successUrl },
    })

    if (error) {
      throw new Error(`LemonSqueezy checkout creation failed: ${error.message}`)
    }
    if (!data?.data) {
      throw new Error('Failed to create LemonSqueezy purchase checkout')
    }

    return { sessionId: data.data.id, url: data.data.attributes.url as string }
  }

  /**
   * Create a customer portal session
   * LemonSqueezy provides a signed portal URL on the customer object
   */
  async createCustomerPortalSession(params: CustomerPortalParams): Promise<CustomerPortalResult> {
    const { tenant, returnUrl } = params

    const customer = await PaymentCustomer.requireByTenant(tenant.tenantId, this.name)

    if (app.inTest) {
      return { url: returnUrl }
    }

    const { data, error } = await lsGetCustomer(customer.providerCustomerId)
    if (error) {
      throw new Error(`Failed to retrieve LemonSqueezy customer: ${error.message}`)
    }

    const url = data?.data.attributes.urls.customer_portal
    if (!url) {
      throw new Error('Customer portal URL not available for this customer')
    }

    return { url }
  }

  /**
   * Verify webhook signature using HMAC-SHA256
   */
  verifyWebhookSignature(rawPayload: string, signature: string): boolean {
    const webhookSecret = env.get('LEMONSQUEEZY_WEBHOOK_SECRET')
    if (!webhookSecret) {
      throw new WebhookVerificationError(this.name, 'LEMONSQUEEZY_WEBHOOK_SECRET is not configured')
    }

    try {
      const hmac = crypto.createHmac('sha256', webhookSecret)
      const digest = hmac.update(rawPayload).digest('hex')
      const signatureBuffer = Buffer.from(signature, 'hex')
      const digestBuffer = Buffer.from(digest, 'hex')

      if (signatureBuffer.length !== digestBuffer.length) {
        return false
      }

      return crypto.timingSafeEqual(signatureBuffer, digestBuffer)
    } catch {
      return false
    }
  }

  /**
   * Handle webhook events
   */
  async handleWebhook(event: WebhookEvent): Promise<WebhookResult> {
    // Verify signature
    if (!this.verifyWebhookSignature(event.rawPayload, event.signature)) {
      throw new WebhookVerificationError(this.name, 'Invalid webhook signature')
    }

    // Parse the webhook body
    const body: LemonSqueezyWebhookBody = JSON.parse(event.rawPayload)
    const eventId = buildLemonSqueezyEventId(event.rawPayload)
    const eventType = body.meta.event_name

    const isStateEvent = SUBSCRIPTION_STATE_EVENTS.has(eventType)
    const claim: WebhookEventClaim = {
      provider: this.name,
      eventId,
      eventType,
      subjectId: isStateEvent ? String(body.data.id) : null,
      occurredAt: isStateEvent ? parseProviderDate(body.data.attributes.updated_at) : null,
    }

    return processWebhookEvent(claim, async (trx) => {
      switch (eventType) {
        case 'order_created':
          await this.handleOrderCreated(body, trx)
          break

        case 'subscription_created':
          await this.handleSubscriptionCreated(body, trx)
          break

        case 'subscription_updated':
        case 'subscription_cancelled':
        case 'subscription_resumed':
          await this.handleSubscriptionUpdated(body, claim, trx)
          break

        case 'subscription_expired':
          await this.handleSubscriptionExpired(body, claim, trx)
          break

        case 'subscription_payment_failed':
          await this.handlePaymentFailed(body, trx)
          break

        case 'subscription_payment_success':
          await this.handlePaymentSucceeded(body, trx)
          break

        case 'order_refunded':
          await this.handleOrderRefunded(body, trx)
          break

        default:
          // Unhandled event type - still mark as processed
          break
      }
    })
  }

  /**
   * Cancel a subscription at the end of the paid period
   */
  async cancelSubscription(providerSubscriptionId: string): Promise<void> {
    // The SDK reports failures in its result instead of throwing
    const { error } = await lsCancelSubscription(providerSubscriptionId)
    if (error) {
      throw new Error(`LemonSqueezy subscription cancellation failed: ${error.message}`)
    }
  }

  /**
   * Whether the subscription ended, or will not renew
   */
  async isSubscriptionCancelled(providerSubscriptionId: string): Promise<boolean> {
    const { data, error } = await lsGetSubscription(providerSubscriptionId)
    if (error) {
      throw new Error(`LemonSqueezy subscription lookup failed: ${error.message}`)
    }
    return data.data.attributes.cancelled || data.data.attributes.status === 'expired'
  }

  /**
   * Handle order_created: fulfil plugin purchases. The order of a subscription does not name
   * the subscription; that one is provisioned by subscription_created.
   */
  private async handleOrderCreated(
    body: LemonSqueezyWebhookBody,
    trx: TransactionClientContract
  ): Promise<void> {
    const purchase = extractLemonSqueezyPurchase(body)
    if (purchase) {
      await pluginPurchaseFulfillmentService.fulfill(purchase, trx)
    }
  }

  /**
   * Handle subscription_created event (checkout completed)
   * Tenant is the billing unit - extract tenantId from custom_data
   */
  private async handleSubscriptionCreated(
    body: LemonSqueezyWebhookBody,
    trx: TransactionClientContract
  ): Promise<void> {
    if (isPurchaseMetadata(body.meta.custom_data)) {
      return
    }

    // Extract tenant info from custom_data
    const customData = body.meta.custom_data
    if (!customData?.tenant_id) {
      throw new Error('Missing tenant_id in LemonSqueezy webhook custom_data')
    }

    const tenantId = Number.parseInt(customData.tenant_id, 10)
    if (!tenantId || Number.isNaN(tenantId)) {
      throw new Error(`Invalid tenant_id in custom_data: ${customData.tenant_id}`)
    }

    const attributes = body.data.attributes

    const subscriptionId = String(body.data.id)
    const customerId = String(attributes.customer_id)

    // Find price by variant ID stored in our DB as providerPriceId
    const variantId = attributes.variant_id as number | undefined
    if (!variantId) {
      throw new Error('Missing variant_id in LemonSqueezy subscription webhook')
    }

    const price = await Price.findByProviderPriceId(this.name, String(variantId))
    if (!price) {
      throw new Error(`Price not found for LemonSqueezy variant ID: ${variantId}`)
    }

    const newSubscription = await provisionSubscription(
      {
        provider: this.name,
        tenantId,
        tierId: price.product.tierId,
        customerId,
        providerSubscriptionId: subscriptionId,
        status: subscriptionStatus(attributes),
        expiresAt: subscriptionPeriodEnd(attributes),
        cancelAtPeriodEnd: attributes.cancelled === true,
        // The webhook does not name the checkout
        discount: readDiscountRedemption(customData, null),
        cancelAtProvider: (id) => this.cancelSubscription(id),
      },
      trx
    )
    if (!newSubscription) {
      return
    }

    announceSubscriptionCreated(
      this.name,
      newSubscription,
      {
        customerId,
        price: { amount: price.unitAmount, currency: price.currency, interval: price.interval },
        meta: { lemonSqueezySubscriptionId: subscriptionId },
      },
      trx
    )
  }

  /**
   * Handle subscription_updated / subscription_cancelled / subscription_resumed event. A
   * cancellation only sets the date on which the subscription will end; resuming clears it.
   */
  private async handleSubscriptionUpdated(
    body: LemonSqueezyWebhookBody,
    event: WebhookEventClaim,
    trx: TransactionClientContract
  ): Promise<void> {
    const attributes = body.data.attributes
    const subscription = await findProviderSubscription(this.name, String(body.data.id), trx)
    if (!subscription) {
      // Subscription not found - might be created outside our system
      return
    }

    const lsStatus = attributes.status as string
    const status = subscriptionStatus(attributes)

    // The plan may have changed
    const variantId = attributes.variant_id as number | undefined
    const price = variantId ? await Price.findByProviderPriceId(this.name, String(variantId)) : null

    const previousStatus = await applySubscriptionState(
      subscription,
      {
        status,
        expiresAt: subscriptionPeriodEnd(attributes),
        cancelAtPeriodEnd: attributes.cancelled === true,
        pauseAtPeriodEnd: status !== 'active' && isPaused(attributes),
        tierId: price?.product.tierId,
      },
      event,
      trx
    )
    if (!previousStatus) {
      return
    }

    announceSubscriptionUpdated(
      this.name,
      subscription,
      { previousStatus, meta: { lemonSqueezyStatus: lsStatus } },
      trx
    )
  }

  /**
   * Handle subscription_expired event: the subscription is over
   */
  private async handleSubscriptionExpired(
    body: LemonSqueezyWebhookBody,
    event: WebhookEventClaim,
    trx: TransactionClientContract
  ): Promise<void> {
    const providerSubscriptionId = String(body.data.id)
    const meta = { lemonSqueezySubscriptionId: providerSubscriptionId }
    await endProviderSubscription(providerSubscriptionId, event, meta, trx)
  }

  /**
   * Handle subscription_payment_failed event
   */
  private async handlePaymentFailed(
    body: LemonSqueezyWebhookBody,
    trx: TransactionClientContract
  ): Promise<void> {
    const attributes = body.data.attributes
    const subscriptionId = attributes.subscription_id ? String(attributes.subscription_id) : null
    await reportPaymentFailure(
      this.name,
      {
        subscriptionId,
        invoiceId: body.data.id,
        resource: { type: 'subscription_invoice', id: body.data.id },
        meta: { invoiceId: body.data.id, lemonSqueezySubscriptionId: subscriptionId },
      },
      trx
    )
  }

  /**
   * Handle subscription_payment_success event
   */
  private async handlePaymentSucceeded(
    body: LemonSqueezyWebhookBody,
    trx: TransactionClientContract
  ): Promise<void> {
    const attributes = body.data.attributes
    const subscriptionId = attributes.subscription_id ? String(attributes.subscription_id) : null
    if (!subscriptionId) {
      return
    }

    const subscription = await findProviderSubscription(this.name, subscriptionId, trx)
    if (!subscription) {
      return
    }

    // Update expiration based on renews_at from the subscription invoice
    await extendPaidPeriod(subscription, parseProviderDate(attributes.renews_at))

    announceInvoicePaid(
      this.name,
      subscription,
      {
        invoiceId: body.data.id,
        amountPaid: attributes.total as number | undefined,
        currency: attributes.currency as string | undefined,
        meta: { invoiceId: body.data.id },
      },
      trx
    )
  }

  /**
   * Handle order_refunded event: claw back plugin purchases.
   * Subscription order refunds are not handled here.
   */
  private async handleOrderRefunded(
    body: LemonSqueezyWebhookBody,
    trx: TransactionClientContract
  ): Promise<void> {
    const purchaseRefund = extractLemonSqueezyRefund(body)
    if (purchaseRefund) {
      await pluginPurchaseRefundService.refund(purchaseRefund, trx)
    }
  }
}
