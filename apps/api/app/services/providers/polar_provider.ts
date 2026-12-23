import { Polar } from '@polar-sh/sdk'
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
import { discountNotSupported, readDiscountRedemption } from '#services/providers/checkout_discount'
import {
  applySubscriptionState,
  endSubscription,
  extendPaidPeriod,
  findProviderSubscription,
  mapProviderStatus,
  parseProviderDate,
  processWebhookEvent,
  provisionSubscription,
} from '#services/providers/subscription_webhook_sync'
import {
  announceInvoicePaid,
  announceSubscriptionCancelled,
  announceSubscriptionCreated,
  announceSubscriptionUpdated,
} from '#services/providers/subscription_announcements'
import { extractPolarPurchase } from '#services/plugin_purchases/provider_purchase_extractors'
import { isPurchaseMetadata } from '#services/plugin_purchases/purchase_metadata'
import { pluginPurchaseFulfillmentService } from '#services/plugin_purchases/plugin_purchase_fulfillment_service'
import { extractPolarRefund } from '#services/plugin_purchases/provider_refund_extractors'
import { pluginPurchaseRefundService } from '#services/plugin_purchases/plugin_purchase_refund_service'
import { PaymentProviderConfigError, WebhookVerificationError } from '#exceptions/billing_errors'

const WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = (() => {
  const parsed = Number.parseInt(process.env.PAYMENT_WEBHOOK_TOLERANCE_SECONDS ?? '', 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 300
})()

/**
 * Polar webhook event data shape
 * Polar uses the Standard Webhooks (Svix) format for signatures. The payload is snake_case;
 * only the SDK translates fields to camelCase.
 */
interface PolarWebhookPayload {
  type: string
  timestamp: string
  data: Record<string, unknown>
}

type ParsedPolarSignature = {
  webhookId: string
  timestamp: string
  signatureHeader: string
}

/**
 * Parse pipe-delimited Polar signature payload from controller.
 * Format: "webhookId|timestamp|signatureHeader"
 */
function parsePolarSignature(signature: string): ParsedPolarSignature | null {
  const parts = signature.split('|')
  if (parts.length !== 3) {
    return null
  }

  const [webhookId, timestamp, signatureHeader] = parts
  if (!webhookId || !timestamp || !signatureHeader) {
    return null
  }

  return { webhookId, timestamp, signatureHeader }
}

export default class PolarProvider implements PaymentProvider {
  readonly name = 'polar'
  private polar: Polar
  readonly organizationId: string | undefined

  constructor() {
    const accessToken = env.get('POLAR_ACCESS_TOKEN')
    if (!accessToken) {
      throw new PaymentProviderConfigError('polar', 'POLAR_ACCESS_TOKEN')
    }

    this.organizationId = env.get('POLAR_ORGANIZATION_ID')
    this.polar = new Polar({ accessToken })
  }

  /**
   * Create a checkout session for subscription
   * Tenant is the billing unit - no user-level subscriptions
   */
  async createCheckoutSession(params: CheckoutSessionParams): Promise<CheckoutSessionResult> {
    const { tenant, priceId, successUrl, metadata, discount } = params

    // Get the price from our database
    const price = await Price.query()
      .where('id', priceId)
      .where('provider', this.name)
      .preload('product', (query) => {
        query.preload('tier')
      })
      .firstOrFail()

    if (app.inTest) {
      return { sessionId: 'test_session', url: successUrl }
    }

    // Polar SDK requires product IDs (not price IDs)
    // The providerProductId on our Product model maps to Polar's product ID
    const result = await this.polar.checkouts.create({
      products: [price.product.providerProductId],
      discountId: discount
        ? await this.createDiscount(discount, price.product.providerProductId)
        : undefined,
      successUrl,
      customerEmail: tenant.email,
      metadata: {
        ...metadata,
        tenant_id: String(tenant.tenantId),
        tier_id: String(price.product.tierId),
      },
    })

    return {
      sessionId: result.id,
      url: result.url,
    }
  }

  /**
   * Create a single-use Polar discount for the first payment; returns its ID
   */
  private async createDiscount(
    { code, type, value, currency }: CheckoutDiscount,
    providerProductId: string
  ): Promise<string> {
    if (type === 'fixed' && currency !== 'usd') {
      // The installed SDK only creates fixed discounts in US dollars
      throw discountNotSupported('This discount code can only be used for prices in USD')
    }

    const shared = {
      name: code,
      duration: 'once' as const,
      maxRedemptions: 1,
      products: [providerProductId],
      organizationId: this.organizationId,
    }
    const discount = await this.polar.discounts.create(
      type === 'percent'
        ? { ...shared, type: 'percentage', basisPoints: Math.round(value * 100) }
        : { ...shared, type: 'fixed', amount: value, currency }
    )
    return discount.id
  }

  /**
   * Create a one-off purchase checkout (plugin purchasable)
   * providerPriceId maps to a Polar one-time product ID. Checkout metadata is
   * copied onto the resulting order, which is fulfilled on order.paid.
   */
  async createPurchaseCheckout(params: PurchaseCheckoutParams): Promise<CheckoutSessionResult> {
    const { tenant, providerPriceId, successUrl, cancelUrl, metadata } = params

    if (app.inTest) {
      return { sessionId: 'test_purchase_session', url: successUrl }
    }

    const result = await this.polar.checkouts.create({
      products: [providerPriceId],
      successUrl,
      returnUrl: cancelUrl,
      customerEmail: tenant.email,
      metadata,
    })

    return { sessionId: result.id, url: result.url }
  }

  /**
   * Create a customer portal session
   */
  async createCustomerPortalSession(params: CustomerPortalParams): Promise<CustomerPortalResult> {
    const { tenant, returnUrl } = params

    // Find existing payment customer
    const paymentCustomer = await PaymentCustomer.findByTenant(tenant.tenantId, this.name)

    if (!paymentCustomer) {
      throw new Error('No payment customer found for this tenant')
    }

    if (app.inTest) {
      return { url: returnUrl }
    }

    const session = await this.polar.customerSessions.create({
      customerId: paymentCustomer.providerCustomerId,
    })

    return {
      url: session.customerPortalUrl,
    }
  }

  /**
   * Verify webhook signature using Standard Webhooks (Svix) format
   *
   * Polar uses the Standard Webhooks spec with headers:
   *   - webhook-id
   *   - webhook-timestamp
   *   - webhook-signature (format: "v1,BASE64_HMAC")
   *
   * Since our PaymentProvider interface passes a single signature string,
   * we encode webhook-id, webhook-timestamp, and webhook-signature as a
   * pipe-delimited string from the controller: "webhookId|timestamp|signature"
   *
   * The HMAC is computed over: `${webhookId}.${timestamp}.${body}`
   * using the base64-decoded webhook secret.
   */
  verifyWebhookSignature(rawPayload: string, signature: string): boolean {
    const webhookSecret = env.get('POLAR_WEBHOOK_SECRET')
    if (!webhookSecret) {
      throw new PaymentProviderConfigError('polar', 'POLAR_WEBHOOK_SECRET')
    }

    try {
      const parsedSignature = parsePolarSignature(signature)
      if (!parsedSignature) {
        return false
      }

      const { webhookId, timestamp, signatureHeader } = parsedSignature
      const parsedTimestamp = Number.parseInt(timestamp, 10)
      if (Number.isNaN(parsedTimestamp)) {
        return false
      }

      const now = Math.floor(Date.now() / 1000)
      if (Math.abs(now - parsedTimestamp) > WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS) {
        return false
      }

      // Parse the signature header (format: "v1,BASE64_HMAC")
      const signatures = signatureHeader.split(' ')
      const signedContent = `${webhookId}.${timestamp}.${rawPayload}`

      // Polar webhook secret may be prefixed with "whsec_"
      const secretBytes = Buffer.from(
        webhookSecret.startsWith('whsec_') ? webhookSecret.slice(6) : webhookSecret,
        'base64'
      )

      const expectedSignature = crypto
        .createHmac('sha256', secretBytes)
        .update(signedContent)
        .digest('base64')

      // Check against all provided signature versions
      for (const sig of signatures) {
        const [version, value] = sig.split(',')
        if (version === 'v1' && value) {
          // Constant-time comparison
          const expected = Buffer.from(expectedSignature)
          const received = Buffer.from(value)
          if (expected.length === received.length && crypto.timingSafeEqual(expected, received)) {
            return true
          }
        }
      }

      return false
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
      throw new WebhookVerificationError(this.name)
    }

    // Parse and validate signature envelope so we can use webhook-id for idempotency.
    const parsedSignature = parsePolarSignature(event.signature)
    if (!parsedSignature) {
      throw new WebhookVerificationError(this.name, 'Invalid webhook signature envelope')
    }

    // Parse the webhook payload
    const payload: PolarWebhookPayload = JSON.parse(event.rawPayload)
    const eventType = payload.type
    const data = payload.data

    /**
     * Idempotency key:
     * Use Standard Webhooks webhook-id (stable across retries, unique per event).
     *
     * Prior implementation keyed on `${eventType}_${data.id}`, which incorrectly
     * collapsed distinct events for the same subscription/resource (for example
     * repeated `subscription.updated` events), causing legitimate updates to be dropped.
     */
    const eventId = parsedSignature.webhookId

    const subjectId = this.eventSubscriptionId(eventType, data)
    const claim: WebhookEventClaim = {
      provider: this.name,
      eventId,
      eventType,
      subjectId,
      occurredAt: subjectId ? parseProviderDate(payload.timestamp) : null,
    }

    return processWebhookEvent(claim, async (trx) => {
      switch (eventType) {
        case 'checkout.updated':
          await this.handleCheckoutUpdated(data, trx)
          break

        case 'subscription.updated':
        case 'subscription.active':
        case 'subscription.canceled':
          await this.handleSubscriptionUpdated(data, claim, trx)
          break

        case 'subscription.revoked':
          await this.handleSubscriptionRevoked(data, claim, trx)
          break

        case 'order.created':
          await this.handlePurchaseOrder(data, trx)
          break

        case 'order.paid':
          await this.handleOrderPaid(data, trx)
          break

        case 'order.refunded':
          await this.handleOrderRefunded(data, trx)
          break

        default:
          // Unhandled event type - still mark as processed
          break
      }
    })
  }

  /**
   * Subscription whose state an event reports, used to put events in order
   */
  private eventSubscriptionId(eventType: string, data: Record<string, unknown>): string | null {
    switch (eventType) {
      case 'subscription.updated':
      case 'subscription.active':
      case 'subscription.canceled':
      case 'subscription.revoked':
        return data.id as string
      case 'checkout.updated':
        return data.status === 'succeeded' ? (data.subscription_id as string | null) : null
      default:
        return null
    }
  }

  /**
   * Cancel a subscription at the end of the paid period
   */
  async cancelSubscription(providerSubscriptionId: string): Promise<void> {
    await this.polar.subscriptions.update({
      id: providerSubscriptionId,
      subscriptionUpdate: { cancelAtPeriodEnd: true },
    })
  }

  /**
   * Whether the subscription ended, or will not renew
   */
  async isSubscriptionCancelled(providerSubscriptionId: string): Promise<boolean> {
    const subscription = await this.polar.subscriptions.get({ id: providerSubscriptionId })
    return subscription.status === 'canceled' || subscription.cancelAtPeriodEnd
  }

  /**
   * Handle checkout.updated event, sent when a checkout succeeds
   * Tenant is the billing unit - extract tenantId from metadata
   */
  private async handleCheckoutUpdated(
    data: Record<string, unknown>,
    trx: TransactionClientContract
  ): Promise<void> {
    // Purchase checkouts are fulfilled from the order (order.paid), not here
    if (isPurchaseMetadata(data.metadata)) {
      return
    }

    // A confirmed checkout is not paid yet
    if (data.status !== 'succeeded') {
      return
    }

    // Extract tenant info from metadata
    const metadata = (data.metadata as Record<string, string>) || {}
    const tenantIdStr = metadata.tenant_id
    if (!tenantIdStr) {
      throw new Error('Missing tenant_id in checkout metadata')
    }

    const tenantId = Number.parseInt(tenantIdStr, 10)
    if (!tenantId || Number.isNaN(tenantId)) {
      throw new Error(`Invalid tenant_id in checkout metadata: ${tenantIdStr}`)
    }

    // Extract subscription and customer info from checkout data
    const customerId = data.customer_id as string | null
    if (!customerId) {
      throw new Error('Missing customer_id in checkout data')
    }

    const subscriptionId = data.subscription_id as string | null
    if (!subscriptionId) {
      throw new Error('Missing subscription_id in checkout data')
    }

    // The checkout has neither the subscription status nor the end of the paid period
    const polarSubscription = await this.polar.subscriptions.get({ id: subscriptionId })

    // product_price_id is deprecated on checkouts and may be null
    const productPriceId =
      (data.product_price_id as string | null) ?? polarSubscription.prices[0]?.id
    if (!productPriceId) {
      throw new Error('Missing product_price_id in checkout data')
    }

    const price = await Price.findByProviderPriceId(this.name, productPriceId)
    if (!price) {
      throw new Error(`Price not found for Polar price ID: ${productPriceId}`)
    }

    const { currentPeriodEnd } = polarSubscription
    const newSubscription = await provisionSubscription(
      {
        provider: this.name,
        tenantId,
        tierId: price.product.tierId,
        customerId,
        providerSubscriptionId: subscriptionId,
        status: mapProviderStatus(this.name, polarSubscription.status),
        expiresAt: currentPeriodEnd ? DateTime.fromJSDate(currentPeriodEnd) : null,
        discount: readDiscountRedemption(metadata, data.id as string),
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
        price: {
          amount: polarSubscription.amount,
          currency: polarSubscription.currency,
          interval: polarSubscription.recurringInterval,
        },
        meta: { polarSubscriptionId: subscriptionId },
      },
      trx
    )
  }

  /**
   * Handle subscription.updated / subscription.active / subscription.canceled event. A canceled
   * subscription keeps its status until it ends; subscription.revoked reports the end.
   */
  private async handleSubscriptionUpdated(
    data: Record<string, unknown>,
    event: WebhookEventClaim,
    trx: TransactionClientContract
  ): Promise<void> {
    const polarSubscriptionId = data.id as string
    if (!polarSubscriptionId) {
      return
    }

    const subscription = await findProviderSubscription(this.name, polarSubscriptionId, trx)
    if (!subscription) {
      // Subscription not found - might be created outside our system
      return
    }

    const polarStatus = data.status as string
    const status = mapProviderStatus(this.name, polarStatus)

    // The plan may have changed
    const prices = data.prices as Array<Record<string, unknown>> | undefined
    const polarPriceId = prices?.[0]?.id as string | undefined
    const price = polarPriceId ? await Price.findByProviderPriceId(this.name, polarPriceId) : null

    const previousStatus = await applySubscriptionState(
      subscription,
      {
        status,
        expiresAt: parseProviderDate(data.ends_at) ?? parseProviderDate(data.current_period_end),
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
      {
        previousStatus,
        price: { amount: data.amount, currency: data.currency, interval: data.recurring_interval },
        meta: { polarStatus },
      },
      trx
    )
  }

  /**
   * Handle subscription.revoked event: the subscription is over
   */
  private async handleSubscriptionRevoked(
    data: Record<string, unknown>,
    event: WebhookEventClaim,
    trx: TransactionClientContract
  ): Promise<void> {
    const polarSubscriptionId = data.id as string
    if (!polarSubscriptionId) {
      return
    }

    const subscription = await findProviderSubscription(this.name, polarSubscriptionId, trx)
    if (!subscription || !(await endSubscription(subscription, event, trx))) {
      return
    }

    announceSubscriptionCancelled(this.name, subscription, { polarSubscriptionId }, trx)
  }

  /**
   * Fulfil a plugin purchase order (an order carrying the purchase metadata). Returns false
   * when the order is not a purchase.
   */
  private async handlePurchaseOrder(
    data: Record<string, unknown>,
    trx: TransactionClientContract
  ): Promise<boolean> {
    const purchase = extractPolarPurchase(data)
    if (!purchase) {
      return false
    }
    await pluginPurchaseFulfillmentService.fulfill(purchase, trx)
    return true
  }

  /**
   * Handle order.refunded: claw back plugin purchases (orders carrying the
   * purchase metadata). Subscription order refunds are not handled here.
   */
  private async handleOrderRefunded(
    data: Record<string, unknown>,
    trx: TransactionClientContract
  ): Promise<void> {
    const refund = extractPolarRefund(data)
    if (refund) {
      await pluginPurchaseRefundService.refund(refund, trx)
    }
  }

  /**
   * Handle order.paid event (purchase, first payment or renewal). order.created is also sent
   * for orders that are still unpaid.
   */
  private async handleOrderPaid(
    data: Record<string, unknown>,
    trx: TransactionClientContract
  ): Promise<void> {
    if (await this.handlePurchaseOrder(data, trx)) {
      return
    }

    const subscriptionId = data.subscription_id as string | null
    if (!subscriptionId) {
      return
    }

    const subscription = await findProviderSubscription(this.name, subscriptionId, trx)
    if (!subscription) {
      return
    }

    // Polar orders include subscription details with period info
    const subscriptionData = data.subscription as Record<string, unknown> | null
    await extendPaidPeriod(subscription, parseProviderDate(subscriptionData?.current_period_end))

    const orderId = (data.id as string) || 'unknown'
    announceInvoicePaid(
      this.name,
      subscription,
      {
        invoiceId: orderId,
        amountPaid: data.total_amount as number | undefined,
        currency: data.currency as string | undefined,
        meta: { orderId },
      },
      trx
    )
  }
}
