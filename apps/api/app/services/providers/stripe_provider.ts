import Stripe from 'stripe'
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
import { PaymentProviderConfigError } from '#exceptions/billing_errors'
import PaymentCustomer from '#models/payment_customer'
import Price from '#models/price'
import type { WebhookEventClaim } from '#models/processed_webhook_event'
import { readDiscountRedemption } from '#services/providers/checkout_discount'
import {
  applySubscriptionState,
  endProviderSubscription,
  extendPaidPeriod,
  findProviderSubscription,
  mapProviderStatus,
  processWebhookEvent,
  provisionSubscription,
  reportPaymentFailure,
} from '#services/providers/subscription_webhook_sync'
import {
  announceInvoicePaid,
  announceSubscriptionCreated,
  announceSubscriptionUpdated,
} from '#services/providers/subscription_announcements'
import { extractStripePurchase } from '#services/plugin_purchases/provider_purchase_extractors'
import { pluginPurchaseFulfillmentService } from '#services/plugin_purchases/plugin_purchase_fulfillment_service'
import { extractStripeRefund } from '#services/plugin_purchases/provider_refund_extractors'
import { pluginPurchaseRefundService } from '#services/plugin_purchases/plugin_purchase_refund_service'

/**
 * End of the paid period. Since API version 2025-03-31.basil it is on the subscription items.
 */
function subscriptionPeriodEnd(subscription: Stripe.Subscription): DateTime | null {
  const periodEnd = subscription.items.data[0]?.current_period_end
  return periodEnd ? DateTime.fromSeconds(periodEnd) : null
}

/**
 * Whether the subscription ends with the current period. The customer portal only sets cancel_at
 * for subscriptions in flexible billing mode. After a later date, it still renews first.
 */
function endsWithPeriod(subscription: Stripe.Subscription): boolean {
  const { cancel_at: cancelAt, cancel_at_period_end: cancelAtPeriodEnd, items } = subscription
  const periodEnd = items.data[0]?.current_period_end
  return Boolean(cancelAtPeriodEnd || (cancelAt && periodEnd && cancelAt <= periodEnd))
}

/**
 * Subscription of an invoice. Since API version 2025-03-31.basil it is on the invoice parent.
 */
function invoiceSubscriptionId(invoice: Stripe.Invoice): string | null {
  const subscription = invoice.parent?.subscription_details?.subscription
  return typeof subscription === 'string' ? subscription : (subscription?.id ?? null)
}

/**
 * Subscription whose state an event reports, used to put events in order
 */
function eventSubscriptionId(event: Stripe.Event): string | null {
  switch (event.type) {
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      return event.data.object.id
    case 'checkout.session.completed': {
      const subscription = event.data.object.subscription
      return typeof subscription === 'string' ? subscription : (subscription?.id ?? null)
    }
    default:
      return null
  }
}

/**
 * Parameters of the Checkout Session of a subscription. With a trial, the card is still collected
 * at checkout, so that the subscription is charged when the trial ends.
 */
export function subscriptionCheckoutParams(
  input: CheckoutSessionParams & {
    price: Price
    clientReferenceId: string
    customerId: string | undefined
    couponId: string | undefined
  }
): Stripe.Checkout.SessionCreateParams {
  const { tenant, price, customerId, metadata, trialDays } = input
  return {
    mode: 'subscription',
    payment_method_types: ['card'],
    line_items: [
      {
        price: price.providerPriceId,
        quantity: 1,
      },
    ],
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    discounts: input.couponId ? [{ coupon: input.couponId }] : undefined,
    client_reference_id: input.clientReferenceId,
    customer: customerId,
    customer_email: customerId ? undefined : tenant.email,
    metadata: {
      ...metadata,
      tenant_id: String(tenant.tenantId),
      tier_id: String(price.product.tierId),
    },
    ...(trialDays
      ? {
          subscription_data: { trial_period_days: trialDays },
          payment_method_collection: 'always' as const,
        }
      : {}),
  }
}

export default class StripeProvider implements PaymentProvider {
  readonly name = 'stripe'
  private stripe: Stripe

  constructor() {
    const secretKey = env.get('STRIPE_SECRET_KEY')
    if (!secretKey) {
      throw new PaymentProviderConfigError('stripe', 'STRIPE_SECRET_KEY')
    }
    this.stripe = new Stripe(secretKey)
  }

  /**
   * Create a checkout session for subscription
   * Tenant is the billing unit - no user-level subscriptions
   */
  async createCheckoutSession(params: CheckoutSessionParams): Promise<CheckoutSessionResult> {
    const { tenant, priceId, successUrl, discount } = params

    // Get the price from our database
    const price = await Price.findForProviderOrFail(priceId, this.name)

    // Build client_reference_id: tenant_123
    const clientReferenceId = `tenant_${tenant.tenantId}`

    // Check if we have an existing Stripe customer
    let customerId: string | undefined
    const existingCustomer = await PaymentCustomer.findByTenant(tenant.tenantId, this.name)
    if (existingCustomer) {
      customerId = existingCustomer.providerCustomerId
    }

    if (app.inTest) {
      return { sessionId: 'test_session', url: successUrl }
    }

    // Create the checkout session
    const session = await this.stripe.checkout.sessions.create(
      subscriptionCheckoutParams({
        ...params,
        price,
        clientReferenceId,
        customerId,
        couponId: discount ? await this.createCoupon(discount) : undefined,
      })
    )

    if (!session.url) {
      throw new Error('Failed to create checkout session URL')
    }

    return {
      sessionId: session.id,
      url: session.url,
    }
  }

  /**
   * Create a single-use Stripe coupon for the first invoice; returns its ID
   */
  private async createCoupon(discount: CheckoutDiscount): Promise<string> {
    const coupon = await this.stripe.coupons.create({
      name: discount.code.slice(0, 40), // Longest name Stripe accepts
      duration: 'once',
      max_redemptions: 1,
      ...(discount.type === 'percent'
        ? { percent_off: discount.value }
        : { amount_off: discount.value, currency: discount.currency }),
    })
    return coupon.id
  }

  /**
   * Create a one-off payment checkout (plugin purchasable)
   */
  async createPurchaseCheckout(params: PurchaseCheckoutParams): Promise<CheckoutSessionResult> {
    const { tenant, providerPriceId, successUrl, cancelUrl, metadata } = params
    const existingCustomer = await PaymentCustomer.findByTenant(tenant.tenantId, this.name)

    if (app.inTest) {
      return { sessionId: 'test_purchase_session', url: successUrl }
    }

    const session = await this.stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{ price: providerPriceId, quantity: 1 }],
      success_url: successUrl,
      cancel_url: cancelUrl,
      client_reference_id: `tenant_${tenant.tenantId}`,
      customer: existingCustomer?.providerCustomerId,
      customer_email: existingCustomer ? undefined : tenant.email,
      metadata,
      payment_intent_data: { metadata },
    })

    if (!session.url) {
      throw new Error('Failed to create checkout session URL')
    }

    return { sessionId: session.id, url: session.url }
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

    const session = await this.stripe.billingPortal.sessions.create({
      customer: paymentCustomer.providerCustomerId,
      return_url: returnUrl,
    })

    return {
      url: session.url,
    }
  }

  /**
   * Verify webhook signature
   */
  verifyWebhookSignature(rawPayload: string, signature: string): boolean {
    const webhookSecret = env.get('STRIPE_WEBHOOK_SECRET')
    if (!webhookSecret) {
      throw new Error('STRIPE_WEBHOOK_SECRET is not configured')
    }

    try {
      this.stripe.webhooks.constructEvent(rawPayload, signature, webhookSecret)
      return true
    } catch {
      return false
    }
  }

  /**
   * Handle webhook events
   */
  async handleWebhook(event: WebhookEvent): Promise<WebhookResult> {
    const webhookSecret = env.get('STRIPE_WEBHOOK_SECRET')
    if (!webhookSecret) {
      throw new Error('STRIPE_WEBHOOK_SECRET is not configured')
    }

    // Verify signature
    let stripeEvent: Stripe.Event
    try {
      stripeEvent = this.stripe.webhooks.constructEvent(
        event.rawPayload,
        event.signature,
        webhookSecret
      )
    } catch {
      throw new Error('Invalid webhook signature')
    }

    const claim: WebhookEventClaim = {
      provider: this.name,
      eventId: stripeEvent.id,
      eventType: stripeEvent.type,
      subjectId: eventSubscriptionId(stripeEvent),
      occurredAt: stripeEvent.created ? DateTime.fromSeconds(stripeEvent.created) : null,
    }

    return processWebhookEvent(claim, async (trx) => {
      switch (stripeEvent.type) {
        case 'checkout.session.completed':
          await this.handleCheckoutCompleted(
            stripeEvent.data.object as Stripe.Checkout.Session,
            trx
          )
          break

        case 'checkout.session.async_payment_succeeded':
          await this.handlePurchaseSession(stripeEvent.data.object as Stripe.Checkout.Session, trx)
          break

        case 'customer.subscription.updated':
          await this.handleSubscriptionUpdated(
            stripeEvent.data.object as Stripe.Subscription,
            claim,
            trx
          )
          break

        case 'customer.subscription.deleted':
          await this.handleSubscriptionDeleted(
            stripeEvent.data.object as Stripe.Subscription,
            claim,
            trx
          )
          break

        case 'invoice.payment_failed':
          await this.handlePaymentFailed(stripeEvent.data.object as Stripe.Invoice, trx)
          break

        case 'invoice.payment_succeeded':
          await this.handlePaymentSucceeded(stripeEvent.data.object as Stripe.Invoice, trx)
          break

        case 'charge.refunded':
          await this.handleChargeRefunded(stripeEvent.data.object as Stripe.Charge, trx)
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
    await this.stripe.subscriptions.update(providerSubscriptionId, { cancel_at_period_end: true })
  }

  /**
   * Whether the subscription ended, or will not renew
   */
  async isSubscriptionCancelled(providerSubscriptionId: string): Promise<boolean> {
    const subscription = await this.stripe.subscriptions.retrieve(providerSubscriptionId)
    return subscription.status === 'canceled' || endsWithPeriod(subscription)
  }

  /**
   * Handle checkout.session.completed event
   * Tenant is the billing unit - extract tenantId from client_reference_id
   */
  private async handleCheckoutCompleted(
    session: Stripe.Checkout.Session,
    trx: TransactionClientContract
  ): Promise<void> {
    if (await this.handlePurchaseSession(session, trx)) {
      return
    }

    // Extract tenant info from client_reference_id
    const clientReferenceId = session.client_reference_id
    if (!clientReferenceId) {
      throw new Error('Missing client_reference_id in checkout session')
    }

    // Format: tenant_123
    const [prefix, tenantIdStr] = clientReferenceId.split('_')
    const tenantId = Number.parseInt(tenantIdStr, 10)

    if (prefix !== 'tenant' || !tenantId || Number.isNaN(tenantId)) {
      throw new Error(`Invalid client_reference_id format: ${clientReferenceId}`)
    }

    // Get the Stripe subscription
    if (!session.subscription) {
      throw new Error('Missing subscription in checkout session')
    }

    const stripeSubscription = await this.stripe.subscriptions.retrieve(
      session.subscription as string
    )

    // Get the price from the subscription
    const stripePriceId = stripeSubscription.items.data[0]?.price.id
    if (!stripePriceId) {
      throw new Error('Missing price in Stripe subscription')
    }

    // Find our local price
    const price = await Price.findByProviderPriceId(this.name, stripePriceId)
    if (!price) {
      throw new Error(`Price not found for Stripe price ID: ${stripePriceId}`)
    }

    const customerId = session.customer as string
    const newSubscription = await provisionSubscription(
      {
        provider: this.name,
        tenantId,
        tierId: price.product.tierId,
        customerId,
        providerSubscriptionId: stripeSubscription.id,
        status: mapProviderStatus(this.name, stripeSubscription.status),
        expiresAt: subscriptionPeriodEnd(stripeSubscription),
        cancelAtPeriodEnd: endsWithPeriod(stripeSubscription),
        discount: readDiscountRedemption(session.metadata, session.id),
        trialEndsAt: stripeSubscription.trial_end
          ? DateTime.fromSeconds(stripeSubscription.trial_end)
          : null,
        cancelAtProvider: (id) => this.cancelSubscription(id),
      },
      trx
    )
    if (!newSubscription) {
      return
    }

    const stripePrice = stripeSubscription.items.data[0]?.price
    announceSubscriptionCreated(
      this.name,
      newSubscription,
      {
        customerId,
        price: {
          amount: stripePrice?.unit_amount,
          currency: stripePrice?.currency,
          interval: stripePrice?.recurring?.interval,
        },
        meta: { stripeSubscriptionId: stripeSubscription.id },
      },
      trx
    )
  }

  /**
   * Fulfil a one-off plugin purchase session. Returns false when the session
   * is not a purchase (subscription checkout). Unpaid sessions (async payment
   * methods) are fulfilled later by checkout.session.async_payment_succeeded.
   */
  private async handlePurchaseSession(
    session: Stripe.Checkout.Session,
    trx: TransactionClientContract
  ): Promise<boolean> {
    const purchase = extractStripePurchase(session)
    if (!purchase) {
      return false
    }
    await pluginPurchaseFulfillmentService.fulfill(purchase, trx)
    return true
  }

  /**
   * Handle charge.refunded: claw back plugin purchases paid by this charge.
   * Charges of other payments (subscriptions) match no purchase and are ignored.
   */
  private async handleChargeRefunded(
    charge: Stripe.Charge,
    trx: TransactionClientContract
  ): Promise<void> {
    const refund = extractStripeRefund(charge)
    if (refund) {
      await pluginPurchaseRefundService.refund(refund, trx)
    }
  }

  /**
   * Handle customer.subscription.updated event
   */
  private async handleSubscriptionUpdated(
    stripeSubscription: Stripe.Subscription,
    event: WebhookEventClaim,
    trx: TransactionClientContract
  ): Promise<void> {
    const subscription = await findProviderSubscription(this.name, stripeSubscription.id, trx)
    if (!subscription) {
      // Subscription not found - might be created outside our system
      return
    }

    const status = mapProviderStatus(this.name, stripeSubscription.status)

    // The plan may have changed
    const stripePrice = stripeSubscription.items.data[0]?.price
    const price = stripePrice ? await Price.findByProviderPriceId(this.name, stripePrice.id) : null

    const previousStatus = await applySubscriptionState(
      subscription,
      {
        status,
        expiresAt: subscriptionPeriodEnd(stripeSubscription),
        cancelAtPeriodEnd: endsWithPeriod(stripeSubscription),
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
        price: {
          amount: stripePrice?.unit_amount,
          currency: stripePrice?.currency,
          interval: stripePrice?.recurring?.interval,
        },
        meta: { stripeStatus: stripeSubscription.status },
      },
      trx
    )
  }

  /**
   * Handle customer.subscription.deleted event
   */
  private async handleSubscriptionDeleted(
    stripeSubscription: Stripe.Subscription,
    event: WebhookEventClaim,
    trx: TransactionClientContract
  ): Promise<void> {
    const meta = { stripeSubscriptionId: stripeSubscription.id }
    await endProviderSubscription(stripeSubscription.id, event, meta, trx)
  }

  /**
   * Handle invoice.payment_failed event
   */
  private async handlePaymentFailed(
    invoice: Stripe.Invoice,
    trx: TransactionClientContract
  ): Promise<void> {
    const subscriptionId = invoiceSubscriptionId(invoice)
    await reportPaymentFailure(
      this.name,
      {
        subscriptionId,
        invoiceId: invoice.id,
        resource: { type: 'invoice', id: invoice.id ?? 'unknown' },
        meta: { invoiceId: invoice.id, stripeSubscriptionId: subscriptionId },
      },
      trx
    )
  }

  /**
   * Handle invoice.payment_succeeded event
   */
  private async handlePaymentSucceeded(
    invoice: Stripe.Invoice,
    trx: TransactionClientContract
  ): Promise<void> {
    const subscriptionId = invoiceSubscriptionId(invoice)
    if (!subscriptionId) {
      return
    }

    const subscription = await findProviderSubscription(this.name, subscriptionId, trx)
    if (!subscription) {
      return
    }

    // Update expiration based on invoice period
    const periodEnd = invoice.lines.data[0]?.period?.end
    await extendPaidPeriod(subscription, periodEnd ? DateTime.fromSeconds(periodEnd) : null)

    announceInvoicePaid(
      this.name,
      subscription,
      {
        invoiceId: invoice.id,
        amountPaid: invoice.amount_paid,
        currency: invoice.currency,
        meta: { invoiceId: invoice.id },
      },
      trx
    )
  }
}
