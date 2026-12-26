import crypto from 'node:crypto'
import Stripe from 'stripe'
import type { Polar } from '@polar-sh/sdk'
import type { DateTime } from 'luxon'
import type { PaymentProvider, WebhookResult } from '#services/types/payment_provider'
import Price from '#models/price'
import Product from '#models/product'
import SubscriptionTier from '#models/subscription_tier'
import StripeProvider from '#services/providers/stripe_provider'
import PaddleProvider from '#services/providers/paddle_provider'
import LemonSqueezyProvider from '#services/providers/lemonsqueezy_provider'
import PolarProvider from '#services/providers/polar_provider'
import { uniqueId } from './plugin_purchase_fixtures.js'

/**
 * Signed subscription webhooks in the payload format of each provider, delivered to the real
 * provider classes. Only the provider SDK calls that would leave the machine are stubbed.
 */

const PROVIDER_ENV: Record<string, string> = {
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET || 'whsec_test_webhooks',
  PADDLE_API_KEY: 'pdl_test_key',
  PADDLE_WEBHOOK_SECRET: 'pdl_test_webhook_secret',
  LEMONSQUEEZY_API_KEY: 'ls_test_key',
  LEMONSQUEEZY_STORE_ID: '1',
  LEMONSQUEEZY_WEBHOOK_SECRET: 'ls_test_webhook_secret',
  POLAR_ACCESS_TOKEN: 'polar_test_token',
  POLAR_WEBHOOK_SECRET: `whsec_${Buffer.from('polar-test-webhook-secret').toString('base64')}`,
}

/** Subscriptions the application cancelled at their provider since useProviderEnv() */
export const cancelledAtProvider: string[] = []

/** Configure all providers; returns a function that restores the environment */
export function useProviderEnv(): () => void {
  const previous = Object.keys(PROVIDER_ENV).map((key) => [key, process.env[key]] as const)
  Object.assign(process.env, PROVIDER_ENV)
  cancelledAtProvider.length = 0
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

export interface SubscriptionEventInput {
  subscriptionId: string
  /** Provider ID of the price */
  priceId: string
  tenantId: number
  /** Status in the vocabulary of the provider */
  status: string
  periodEnd: DateTime
  /** When the event happened at the provider */
  at: DateTime
  /** Checkout metadata besides the tenant */
  metadata?: Record<string, string>
  /** Defaults to a customer of this tenant only */
  customerId?: string
  /** End of the free trial the subscription started with (Stripe and Polar) */
  trialEnd?: DateTime
}

export interface ProviderDriver {
  name: string
  /** Checkout of a new subscription completed */
  started(input: SubscriptionEventInput): string
  updated(input: SubscriptionEventInput): string
  /** The customer cancelled: the subscription ends at periodEnd */
  cancellationScheduled(input: SubscriptionEventInput): string
  /** The customer changed their mind before periodEnd */
  cancellationRevoked(input: SubscriptionEventInput): string
  ended(input: SubscriptionEventInput): string
  deliver(payload: string): Promise<WebhookResult>
  /** Provider statuses and the access each of them must give */
  statuses: Record<string, 'active' | 'expired' | 'cancelled'>
  unpaidStatus: string
}

function deliverTo(
  provider: PaymentProvider,
  rawPayload: string,
  signature: string
): Promise<WebhookResult> {
  provider.cancelSubscription = async (providerSubscriptionId) => {
    cancelledAtProvider.push(providerSubscriptionId)
  }
  return provider.handleWebhook({ id: '', type: '', data: {}, rawPayload, signature })
}

function hmac(secret: string | Buffer, content: string, encoding: 'hex' | 'base64'): string {
  return crypto.createHmac('sha256', secret).update(content).digest(encoding)
}

// --- Stripe -------------------------------------------------------------------------------

export function stripeSubscription(input: SubscriptionEventInput): Record<string, unknown> {
  return {
    id: input.subscriptionId,
    object: 'subscription',
    status: input.status,
    cancel_at: null,
    cancel_at_period_end: false,
    trial_end: input.trialEnd?.toUnixInteger() ?? null,
    items: {
      data: [
        {
          current_period_end: input.periodEnd.toUnixInteger(),
          price: {
            id: input.priceId,
            unit_amount: 999,
            currency: 'usd',
            recurring: { interval: 'month' },
          },
        },
      ],
    },
  }
}

export function stripeEvent(type: string, at: DateTime, object: Record<string, unknown>): string {
  return JSON.stringify({
    id: `evt_${uniqueId()}`,
    object: 'event',
    type,
    created: at.toUnixInteger(),
    data: { object },
  })
}

function stripeDriver(): ProviderDriver {
  // What the Stripe API returns for a subscription
  const remote = new Map<string, Record<string, unknown>>()
  return {
    name: 'stripe',
    started(input) {
      remote.set(input.subscriptionId, stripeSubscription(input))
      return stripeEvent('checkout.session.completed', input.at, {
        id: `cs_${uniqueId()}`,
        object: 'checkout.session',
        client_reference_id: `tenant_${input.tenantId}`,
        customer: input.customerId ?? `cus_${input.tenantId}`,
        subscription: input.subscriptionId,
        metadata: { ...input.metadata, tenant_id: String(input.tenantId) },
      })
    },
    updated: (input) =>
      stripeEvent('customer.subscription.updated', input.at, stripeSubscription(input)),
    cancellationScheduled: (input) =>
      stripeEvent('customer.subscription.updated', input.at, {
        ...stripeSubscription(input),
        cancel_at: input.periodEnd.toUnixInteger(),
        cancel_at_period_end: true,
      }),
    cancellationRevoked: (input) =>
      stripeEvent('customer.subscription.updated', input.at, stripeSubscription(input)),
    ended: (input) =>
      stripeEvent('customer.subscription.deleted', input.at, stripeSubscription(input)),
    async deliver(payload) {
      const provider = new StripeProvider()
      const client = (provider as unknown as { stripe: Stripe }).stripe
      client.subscriptions.retrieve = (async (id: string) =>
        remote.get(id)) as unknown as typeof client.subscriptions.retrieve
      const signature = client.webhooks.generateTestHeaderString({
        payload,
        secret: process.env.STRIPE_WEBHOOK_SECRET ?? '',
      })
      return deliverTo(provider, payload, signature)
    },
    statuses: {
      trialing: 'active',
      past_due: 'active',
      canceled: 'cancelled',
      unpaid: 'expired',
      incomplete: 'expired',
      incomplete_expired: 'expired',
      paused: 'expired',
      a_status_of_the_future: 'expired',
    },
    unpaidStatus: 'unpaid',
  }
}

// --- Paddle -------------------------------------------------------------------------------

function paddlePrice(id: string): Record<string, unknown> {
  return {
    id,
    unit_price: { amount: '999', currency_code: 'USD' },
    billing_cycle: { interval: 'month', frequency: 1 },
    quantity: { minimum: 1, maximum: 1 },
  }
}

export function paddleEvent(type: string, at: DateTime, data: Record<string, unknown>): string {
  return JSON.stringify({
    event_id: `evt_${uniqueId()}`,
    notification_id: `ntf_${uniqueId()}`,
    event_type: type,
    occurred_at: at.toISO(),
    data,
  })
}

export function paddleSubscriptionEvent(
  type: string,
  input: SubscriptionEventInput,
  scheduledAction: 'cancel' | 'pause' | 'resume' | null = null
): string {
  const hasPeriod = input.status !== 'canceled' && input.status !== 'paused'
  return paddleEvent(type, input.at, {
    id: input.subscriptionId,
    status: input.status,
    customer_id: `ctm_${input.tenantId}`,
    billing_cycle: { interval: 'month', frequency: 1 },
    scheduled_change: scheduledAction && {
      action: scheduledAction,
      effective_at: input.periodEnd.toISO(),
      resume_at: null,
    },
    current_billing_period: hasPeriod
      ? {
          starts_at: input.periodEnd.minus({ months: 1 }).toISO(),
          ends_at: input.periodEnd.toISO(),
        }
      : null,
    items: [{ status: 'active', quantity: 1, price: paddlePrice(input.priceId) }],
  })
}

export function paddleTransactionCompleted(
  input: Omit<SubscriptionEventInput, 'subscriptionId' | 'status'> & {
    subscriptionId: string | null
    origin?: string
  }
): string {
  return paddleEvent('transaction.completed', input.at, {
    id: `txn_${uniqueId()}`,
    status: 'completed',
    customer_id: input.customerId ?? `ctm_${input.tenantId}`,
    subscription_id: input.subscriptionId,
    origin: input.origin ?? 'web',
    currency_code: 'USD',
    custom_data: { ...input.metadata, tenant_id: String(input.tenantId) },
    billing_period: {
      starts_at: input.periodEnd.minus({ months: 1 }).toISO(),
      ends_at: input.periodEnd.toISO(),
    },
    items: [{ quantity: 1, price: paddlePrice(input.priceId) }],
    payments: [],
  })
}

/** Deliver a Paddle payload that was signed some seconds ago */
export async function deliverPaddle(payload: string, signedSecondsAgo = 0): Promise<WebhookResult> {
  const timestamp = Math.floor(Date.now() / 1000) - signedSecondsAgo
  const hash = hmac(process.env.PADDLE_WEBHOOK_SECRET ?? '', `${timestamp}:${payload}`, 'hex')
  return deliverTo(new PaddleProvider(), payload, `ts=${timestamp};h1=${hash}`)
}

function paddleDriver(): ProviderDriver {
  return {
    name: 'paddle',
    started: (input) => paddleTransactionCompleted(input),
    updated: (input) => paddleSubscriptionEvent('subscription.updated', input),
    cancellationScheduled: (input) =>
      paddleSubscriptionEvent('subscription.updated', input, 'cancel'),
    cancellationRevoked: (input) => paddleSubscriptionEvent('subscription.updated', input),
    ended: (input) =>
      paddleSubscriptionEvent('subscription.canceled', { ...input, status: 'canceled' }),
    deliver: (payload) => deliverPaddle(payload),
    statuses: {
      trialing: 'active',
      past_due: 'active',
      canceled: 'cancelled',
      paused: 'cancelled',
      a_status_of_the_future: 'expired',
    },
    unpaidStatus: 'paused',
  }
}

// --- LemonSqueezy -------------------------------------------------------------------------

export function lemonSqueezyEvent(
  eventName: string,
  tenantId: number,
  data: { id: string; type: string; attributes: Record<string, unknown> },
  metadata: Record<string, string> = {}
): string {
  return JSON.stringify({
    meta: { event_name: eventName, custom_data: { ...metadata, tenant_id: String(tenantId) } },
    data,
  })
}

function lemonSqueezySubscriptionEvent(
  eventName: string,
  input: SubscriptionEventInput,
  endsAt: DateTime | null = null,
  pause: { mode: 'void' | 'free'; resumes_at: string | null } | null = null
): string {
  const data = {
    id: input.subscriptionId,
    type: 'subscriptions',
    attributes: {
      customer_id: input.customerId ?? input.tenantId,
      variant_id: Number(input.priceId),
      status: input.status,
      cancelled: endsAt !== null,
      pause,
      renews_at: input.periodEnd.toISO(),
      ends_at: endsAt?.toISO() ?? null,
      updated_at: input.at.toISO(),
    },
  }
  return lemonSqueezyEvent(eventName, input.tenantId, data, input.metadata)
}

/** The payments are paused until the end of the period */
export function lemonSqueezyPaused(input: SubscriptionEventInput, mode: 'void' | 'free'): string {
  const pause = { mode, resumes_at: input.periodEnd.toISO() }
  return lemonSqueezySubscriptionEvent(
    'subscription_updated',
    { ...input, status: 'paused' },
    null,
    pause
  )
}

function lemonSqueezyDriver(): ProviderDriver {
  return {
    name: 'lemonsqueezy',
    started: (input) => lemonSqueezySubscriptionEvent('subscription_created', input),
    updated: (input) => lemonSqueezySubscriptionEvent('subscription_updated', input),
    cancellationScheduled: (input) =>
      lemonSqueezySubscriptionEvent(
        'subscription_cancelled',
        { ...input, status: 'cancelled' },
        input.periodEnd
      ),
    cancellationRevoked: (input) => lemonSqueezySubscriptionEvent('subscription_resumed', input),
    ended: (input) =>
      lemonSqueezySubscriptionEvent(
        'subscription_expired',
        { ...input, status: 'expired' },
        input.periodEnd
      ),
    deliver: (payload) =>
      deliverTo(
        new LemonSqueezyProvider(),
        payload,
        hmac(process.env.LEMONSQUEEZY_WEBHOOK_SECRET ?? '', payload, 'hex')
      ),
    statuses: {
      on_trial: 'active',
      past_due: 'active',
      cancelled: 'active',
      paused: 'cancelled',
      unpaid: 'expired',
      expired: 'expired',
      a_status_of_the_future: 'expired',
    },
    unpaidStatus: 'unpaid',
  }
}

// --- Polar --------------------------------------------------------------------------------

export function polarEvent(type: string, at: DateTime, data: Record<string, unknown>): string {
  return JSON.stringify({ type, timestamp: at.toISO(), data })
}

export function polarCheckout(
  input: SubscriptionEventInput,
  checkoutStatus: string
): Record<string, unknown> {
  return {
    id: `co_${input.subscriptionId}`,
    status: checkoutStatus,
    customer_id: input.customerId ?? `polar_cus_${input.tenantId}`,
    subscription_id: checkoutStatus === 'succeeded' ? input.subscriptionId : null,
    product_price_id: input.priceId,
    metadata: { ...input.metadata, tenant_id: String(input.tenantId) },
  }
}

function polarSubscriptionEvent(
  type: string,
  input: SubscriptionEventInput,
  endsAt: DateTime | null = null
): string {
  return polarEvent(type, input.at, {
    id: input.subscriptionId,
    status: input.status,
    amount: 999,
    currency: 'usd',
    recurring_interval: 'month',
    current_period_end: input.periodEnd.toISO(),
    cancel_at_period_end: endsAt !== null,
    ends_at: endsAt?.toISO() ?? null,
    prices: [{ id: input.priceId }],
  })
}

function polarDriver(): ProviderDriver {
  // What the Polar SDK returns for a subscription
  const remote = new Map<string, Record<string, unknown>>()
  return {
    name: 'polar',
    started(input) {
      remote.set(input.subscriptionId, {
        id: input.subscriptionId,
        status: input.status,
        amount: 999,
        currency: 'usd',
        recurringInterval: 'month',
        currentPeriodEnd: input.periodEnd.toJSDate(),
        cancelAtPeriodEnd: false,
        trialEnd: input.trialEnd?.toJSDate() ?? null,
        prices: [{ id: input.priceId }],
      })
      return polarEvent('checkout.updated', input.at, polarCheckout(input, 'succeeded'))
    },
    updated: (input) => polarSubscriptionEvent('subscription.updated', input),
    cancellationScheduled: (input) =>
      polarSubscriptionEvent('subscription.canceled', input, input.periodEnd),
    cancellationRevoked: (input) => polarSubscriptionEvent('subscription.uncanceled', input),
    ended: (input) =>
      polarSubscriptionEvent('subscription.revoked', { ...input, status: 'canceled' }),
    async deliver(payload) {
      const provider = new PolarProvider()
      const client = (provider as unknown as { polar: Polar }).polar
      client.subscriptions.get = (async ({ id }: { id: string }) =>
        remote.get(id)) as unknown as typeof client.subscriptions.get
      // The same payload always has the same webhook-id, as in a redelivery
      const webhookId = `msg_${crypto.createHash('sha256').update(payload).digest('hex')}`
      const timestamp = Math.floor(Date.now() / 1000)
      const secret = Buffer.from((process.env.POLAR_WEBHOOK_SECRET ?? '').slice(6), 'base64')
      const signature = hmac(secret, `${webhookId}.${timestamp}.${payload}`, 'base64')
      return deliverTo(provider, payload, `${webhookId}|${timestamp}|v1,${signature}`)
    },
    statuses: {
      trialing: 'active',
      past_due: 'active',
      canceled: 'cancelled',
      unpaid: 'expired',
      incomplete: 'expired',
      incomplete_expired: 'expired',
      a_status_of_the_future: 'expired',
    },
    unpaidStatus: 'unpaid',
  }
}

export const DRIVERS: Record<string, () => ProviderDriver> = {
  stripe: stripeDriver,
  paddle: paddleDriver,
  lemonsqueezy: lemonSqueezyDriver,
  polar: polarDriver,
}

/** Price of a tier at a provider; returns the provider's price ID */
export async function createSubscriptionPrice(
  provider: string,
  tierSlug: string
): Promise<{ priceId: string; tierId: number }> {
  const tier = await SubscriptionTier.findBySlugOrFail(tierSlug)
  const product = await Product.create({
    tierId: tier.id,
    provider,
    providerProductId: `prod_${uniqueId()}`,
  })
  // LemonSqueezy variant IDs are numbers
  const priceId = String(crypto.randomInt(1_000_000, 1_000_000_000))
  await Price.create({
    productId: product.id,
    provider,
    providerPriceId: priceId,
    interval: 'month',
    currency: 'usd',
    unitAmount: 999,
    taxBehavior: 'exclusive',
    isActive: true,
  })
  return { priceId, tierId: tier.id }
}
