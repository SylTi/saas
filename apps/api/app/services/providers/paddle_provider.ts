import crypto from 'node:crypto'
import { Paddle, Environment, EventName, Webhooks } from '@paddle/paddle-node-sdk'
import type { ScheduledChangeAction } from '@paddle/paddle-node-sdk'
import app from '@adonisjs/core/services/app'
import env from '#start/env'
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
import { PaymentProviderConfigError, WebhookVerificationError } from '#exceptions/billing_errors'
import PaymentCustomer from '#models/payment_customer'
import Price from '#models/price'
import type { WebhookEventClaim } from '#models/processed_webhook_event'
import { readDiscountRedemption } from '#services/providers/checkout_discount'
import {
  applySubscriptionState,
  endProviderSubscription,
  findProviderSubscription,
  mapProviderStatus,
  parseProviderDate,
  processWebhookEvent,
  provisionSubscription,
  reportPaymentFailure,
} from '#services/providers/subscription_webhook_sync'
import {
  announceSubscriptionCreated,
  announceSubscriptionUpdated,
} from '#services/providers/subscription_announcements'
import { extractPaddlePurchase } from '#services/plugin_purchases/provider_purchase_extractors'
import { pluginPurchaseFulfillmentService } from '#services/plugin_purchases/plugin_purchase_fulfillment_service'
import { extractPaddleRefund } from '#services/plugin_purchases/provider_refund_extractors'
import { pluginPurchaseRefundService } from '#services/plugin_purchases/plugin_purchase_refund_service'

const WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = (() => {
  const parsed = Number.parseInt(process.env.PAYMENT_WEBHOOK_TOLERANCE_SECONDS ?? '', 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 300
})()

function reportedPrice(price: Record<string, unknown> | undefined): Record<string, unknown> {
  const unitPrice = price?.unitPrice as Record<string, unknown> | undefined
  const billingCycle = price?.billingCycle as Record<string, unknown> | undefined
  return {
    amount: unitPrice?.amount ?? null,
    currency: unitPrice?.currencyCode ?? null,
    interval: billingCycle?.interval ?? null,
  }
}

/** What happens to the subscription at the end of the current period instead of a renewal */
function scheduledAction(data: Record<string, unknown>): ScheduledChangeAction | undefined {
  const scheduledChange = data.scheduledChange as { action?: ScheduledChangeAction } | null
  return scheduledChange?.action
}

/**
 * Discount of a single transaction, on the first payment only. A flat amount needs the currency
 * of the transaction.
 */
function transactionDiscount(
  { code, type, value, currency }: CheckoutDiscount,
  providerPriceId: string
): Record<string, unknown> {
  return {
    discount: {
      type: type === 'percent' ? 'percentage' : 'flat',
      amount: String(value),
      description: code,
      recur: false,
      restrictTo: [providerPriceId],
    },
    ...(type === 'fixed' && { currencyCode: currency.toUpperCase() }),
  }
}

export default class PaddleProvider implements PaymentProvider {
  readonly name = 'paddle'
  private paddle: Paddle

  constructor() {
    const apiKey = env.get('PADDLE_API_KEY')
    if (!apiKey) {
      throw new PaymentProviderConfigError('paddle', 'PADDLE_API_KEY')
    }

    const paddleEnv = env.get('PADDLE_ENVIRONMENT', 'sandbox') as 'sandbox' | 'production'
    const environment = paddleEnv === 'production' ? Environment.production : Environment.sandbox

    this.paddle = new Paddle(apiKey, { environment })
  }

  /**
   * Create a checkout session for subscription
   * Tenant is the billing unit - no user-level subscriptions
   */
  async createCheckoutSession(params: CheckoutSessionParams): Promise<CheckoutSessionResult> {
    const { tenant, priceId, successUrl, metadata, discount } = params

    // Get the price from our database
    const price = await Price.findForProviderOrFail(priceId, this.name)

    // Check if we have an existing Paddle customer
    let customerId: string | undefined
    const existingCustomer = await PaymentCustomer.findByTenant(tenant.tenantId, this.name)
    if (existingCustomer) {
      customerId = existingCustomer.providerCustomerId
    }

    if (app.inTest) {
      return { sessionId: 'test_session', url: successUrl }
    }

    // Create a transaction (Paddle uses transactions for checkout)
    const transactionRequest: Record<string, unknown> = {
      items: [
        {
          priceId: price.providerPriceId,
          quantity: 1,
        },
      ],
      customData: {
        ...metadata,
        tenant_id: String(tenant.tenantId),
        tier_id: String(price.product.tierId),
      },
      ...(discount && transactionDiscount(discount, price.providerPriceId)),
    }

    if (customerId) {
      transactionRequest.customerId = customerId
    }

    const transaction = await this.paddle.transactions.create(
      transactionRequest as unknown as Parameters<typeof this.paddle.transactions.create>[0]
    )

    const checkoutUrl = transaction.checkout?.url
    if (!checkoutUrl) {
      throw new Error('Failed to create Paddle checkout')
    }

    return { sessionId: transaction.id, url: checkoutUrl }
  }

  /**
   * Create a one-off purchase checkout (plugin purchasable)
   * Paddle transactions with a one-time price carry no subscription.
   */
  async createPurchaseCheckout(params: PurchaseCheckoutParams): Promise<CheckoutSessionResult> {
    const { tenant, providerPriceId, successUrl, cancelUrl, metadata } = params
    const existingCustomer = await PaymentCustomer.findByTenant(tenant.tenantId, this.name)

    if (app.inTest) {
      return { sessionId: 'test_purchase_session', url: successUrl }
    }

    const transactionRequest: Record<string, unknown> = {
      items: [{ priceId: providerPriceId, quantity: 1 }],
      customData: { ...metadata, success_url: successUrl, cancel_url: cancelUrl },
    }
    if (existingCustomer) {
      transactionRequest.customerId = existingCustomer.providerCustomerId
    }

    const transaction = await this.paddle.transactions.create(
      transactionRequest as unknown as Parameters<typeof this.paddle.transactions.create>[0]
    )
    const checkoutUrl = (transaction as unknown as { checkout?: { url?: string } }).checkout?.url
    if (!transaction.id || !checkoutUrl) {
      throw new Error('Failed to create Paddle purchase checkout')
    }

    return { sessionId: transaction.id, url: checkoutUrl }
  }

  /**
   * Create a customer portal session
   */
  async createCustomerPortalSession(params: CustomerPortalParams): Promise<CustomerPortalResult> {
    const { tenant, returnUrl } = params

    const paymentCustomer = await PaymentCustomer.requireByTenant(tenant.tenantId, this.name)

    if (app.inTest) {
      return { url: returnUrl }
    }

    const session = await this.paddle.customerPortalSessions.create(
      paymentCustomer.providerCustomerId,
      []
    )

    return { url: session.urls.general.overview }
  }

  /**
   * Verify webhook signature
   * Paddle signature format: ts=TIMESTAMP;h1=HASH
   */
  verifyWebhookSignature(rawPayload: string, signature: string): boolean {
    const webhookSecret = env.get('PADDLE_WEBHOOK_SECRET')
    if (!webhookSecret) {
      throw new WebhookVerificationError('paddle', 'PADDLE_WEBHOOK_SECRET is not configured')
    }

    try {
      // Parse the paddle-signature header: ts=TIMESTAMP;h1=HASH
      const parts = signature.split(';')
      const timestampPart = parts.find((p) => p.startsWith('ts='))
      const hashPart = parts.find((p) => p.startsWith('h1='))

      if (!timestampPart || !hashPart) {
        return false
      }

      const timestamp = timestampPart.replace('ts=', '')
      const expectedHash = hashPart.replace('h1=', '')
      const parsedTimestamp = Number.parseInt(timestamp, 10)

      if (Number.isNaN(parsedTimestamp)) {
        return false
      }

      const now = Math.floor(Date.now() / 1000)
      if (Math.abs(now - parsedTimestamp) > WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS) {
        return false
      }

      // Compute HMAC-SHA256 of "timestamp:rawPayload"
      const computedHash = crypto
        .createHmac('sha256', webhookSecret)
        .update(`${timestamp}:${rawPayload}`)
        .digest('hex')

      // Constant-time comparison
      const expectedBuffer = Buffer.from(expectedHash, 'hex')
      const computedBuffer = Buffer.from(computedHash, 'hex')

      if (expectedBuffer.length !== computedBuffer.length) {
        return false
      }

      return crypto.timingSafeEqual(expectedBuffer, computedBuffer)
    } catch {
      return false
    }
  }

  /**
   * Handle webhook events
   */
  async handleWebhook(event: WebhookEvent): Promise<WebhookResult> {
    if (!this.verifyWebhookSignature(event.rawPayload, event.signature)) {
      throw new WebhookVerificationError('paddle', 'Invalid webhook signature')
    }

    // paddle.webhooks.unmarshal() would verify the signature again, with a fixed 5 second
    // tolerance that rejects slightly delayed deliveries
    const paddleEvent = Webhooks.fromJson(JSON.parse(event.rawPayload))
    const eventType: string = paddleEvent.eventType
    const data = paddleEvent.data as unknown as Record<string, unknown>

    const claim: WebhookEventClaim = {
      provider: this.name,
      eventId: paddleEvent.eventId,
      eventType,
      ...this.eventOrder(eventType, data, paddleEvent.occurredAt),
    }

    return processWebhookEvent(claim, async (trx) => {
      switch (eventType) {
        case EventName.TransactionCompleted:
          await this.handleCheckoutCompleted(data, trx)
          break

        case EventName.SubscriptionUpdated:
          await this.handleSubscriptionUpdated(data, claim, trx)
          break

        case EventName.SubscriptionCanceled:
          await this.handleSubscriptionDeleted(data, claim, trx)
          break

        case EventName.TransactionPaymentFailed:
          await this.handlePaymentFailed(data, trx)
          break

        case EventName.AdjustmentCreated:
        case EventName.AdjustmentUpdated:
          await this.handleAdjustment(data, trx)
          break

        default:
          // Unhandled event type - still mark as processed
          break
      }
    })
  }

  /**
   * Which subscription an event is about, and when the state it reports was true. A transaction
   * does not carry the state of its subscription, so it takes no part in the ordering.
   */
  private eventOrder(
    eventType: string,
    data: Record<string, unknown>,
    occurredAt: string
  ): Pick<WebhookEventClaim, 'subjectId' | 'occurredAt'> {
    switch (eventType) {
      case EventName.SubscriptionUpdated:
      case EventName.SubscriptionCanceled:
        return { subjectId: data.id as string, occurredAt: parseProviderDate(occurredAt) }
      case EventName.TransactionCompleted:
        return { subjectId: data.subscriptionId as string | null }
      default:
        return {}
    }
  }

  /**
   * Handle adjustment.created / adjustment.updated: claw back plugin purchases
   * once a refund adjustment is approved. Adjustments of other transactions
   * (subscriptions) match no purchase and are ignored.
   */
  private async handleAdjustment(
    data: Record<string, unknown>,
    trx: TransactionClientContract
  ): Promise<void> {
    const refund = extractPaddleRefund(data)
    if (refund) {
      await pluginPurchaseRefundService.refund(refund, trx)
    }
  }

  /**
   * Cancel a subscription at the end of the paid period. Paddle refuses that while a pause is
   * scheduled, so the pause is removed first. A paused subscription has no paid period left:
   * Paddle only cancels it immediately, which also drops a scheduled resume.
   */
  async cancelSubscription(providerSubscriptionId: string): Promise<void> {
    const cancel = (): Promise<unknown> =>
      this.paddle.subscriptions.cancel(providerSubscriptionId, {
        effectiveFrom: 'next_billing_period',
      })
    try {
      await cancel()
    } catch (error) {
      const { status, scheduledChange } =
        await this.paddle.subscriptions.get(providerSubscriptionId)
      if (status === 'paused') {
        await this.paddle.subscriptions.cancel(providerSubscriptionId, {
          effectiveFrom: 'immediately',
        })
        return
      }
      if (scheduledChange?.action !== 'pause') throw error
      await this.paddle.subscriptions.update(providerSubscriptionId, { scheduledChange: null })
      await cancel()
    }
  }

  /**
   * Whether the subscription ended, or will not renew
   */
  async isSubscriptionCancelled(providerSubscriptionId: string): Promise<boolean> {
    const subscription = await this.paddle.subscriptions.get(providerSubscriptionId)
    return subscription.status === 'canceled' || subscription.scheduledChange?.action === 'cancel'
  }

  /**
   * Handle transaction.completed event
   * Paddle sends custom data back in the transaction, including tenant_id
   */
  private async handleCheckoutCompleted(
    data: Record<string, unknown>,
    trx: TransactionClientContract
  ): Promise<void> {
    const purchase = extractPaddlePurchase(data)
    if (purchase) {
      await pluginPurchaseFulfillmentService.fulfill(purchase, trx)
      return
    }

    // One-off transactions carry no subscription and are not ours to provision
    const subscriptionId = data.subscriptionId as string | null
    if (!subscriptionId) {
      return
    }

    // Extract tenant info from custom data
    const customData = data.customData as Record<string, string> | null
    if (!customData || !customData.tenant_id) {
      throw new Error('Missing tenant_id in Paddle transaction custom data')
    }

    const tenantId = Number.parseInt(customData.tenant_id, 10)
    if (!tenantId || Number.isNaN(tenantId)) {
      throw new Error(`Invalid tenant_id in custom data: ${customData.tenant_id}`)
    }

    // Get the price from the transaction items
    const items = data.items as Array<Record<string, unknown>> | undefined
    const firstItem = items?.[0] as Record<string, unknown> | undefined
    const priceData = firstItem?.price as Record<string, unknown> | undefined
    const paddlePriceId = priceData?.id as string | undefined

    if (!paddlePriceId) {
      throw new Error('Missing price in Paddle transaction items')
    }

    // Find our local price
    const price = await Price.findByProviderPriceId(this.name, paddlePriceId)
    if (!price) {
      throw new Error(`Price not found for Paddle price ID: ${paddlePriceId}`)
    }

    const customerId = data.customerId as string
    const billingPeriod = data.billingPeriod as Record<string, unknown> | null
    // Renewals complete a transaction too: only the first one creates the subscription
    const newSubscription = await provisionSubscription(
      {
        provider: this.name,
        tenantId,
        tierId: price.product.tierId,
        customerId,
        providerSubscriptionId: subscriptionId,
        status: 'active',
        expiresAt: parseProviderDate(billingPeriod?.endsAt),
        // A transaction does not tell; subscription.updated reports a scheduled cancellation
        cancelAtPeriodEnd: false,
        discount: readDiscountRedemption(customData, data.id as string),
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
        price: reportedPrice(priceData),
        meta: { paddleSubscriptionId: subscriptionId },
      },
      trx
    )
  }

  /**
   * Handle subscription.updated event
   */
  private async handleSubscriptionUpdated(
    data: Record<string, unknown>,
    event: WebhookEventClaim,
    trx: TransactionClientContract
  ): Promise<void> {
    const subscription = await findProviderSubscription(this.name, data.id as string, trx)
    if (!subscription) {
      // Subscription not found - might be created outside our system
      return
    }

    const paddleStatus = data.status as string
    const status = mapProviderStatus(this.name, paddleStatus)
    const currentBillingPeriod = data.currentBillingPeriod as Record<string, unknown> | null

    // The plan may have changed
    const items = data.items as Array<Record<string, unknown>> | undefined
    const priceData = items?.[0]?.price as Record<string, unknown> | undefined
    const paddlePriceId = priceData?.id as string | undefined
    const price = paddlePriceId ? await Price.findByProviderPriceId(this.name, paddlePriceId) : null

    const previousStatus = await applySubscriptionState(
      subscription,
      {
        status,
        expiresAt: parseProviderDate(currentBillingPeriod?.endsAt),
        cancelAtPeriodEnd: scheduledAction(data) === 'cancel',
        pauseAtPeriodEnd: paddleStatus === 'paused' || scheduledAction(data) === 'pause',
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
      { previousStatus, price: reportedPrice(priceData), meta: { paddleStatus } },
      trx
    )
  }

  /**
   * Handle subscription.canceled event
   */
  private async handleSubscriptionDeleted(
    data: Record<string, unknown>,
    event: WebhookEventClaim,
    trx: TransactionClientContract
  ): Promise<void> {
    const paddleSubscriptionId = data.id as string
    await endProviderSubscription(paddleSubscriptionId, event, { paddleSubscriptionId }, trx)
  }

  /**
   * Handle transaction.payment_failed event
   */
  private async handlePaymentFailed(
    data: Record<string, unknown>,
    trx: TransactionClientContract
  ): Promise<void> {
    const paddleSubscriptionId = data.subscriptionId as string | null
    const transactionId = data.id as string
    await reportPaymentFailure(
      this.name,
      {
        subscriptionId: paddleSubscriptionId,
        invoiceId: transactionId,
        resource: { type: 'transaction', id: transactionId },
        meta: { transactionId, paddleSubscriptionId },
      },
      trx
    )
  }
}
