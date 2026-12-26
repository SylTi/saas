import { test } from '@japa/runner'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import type { EmitOptions } from '#services/audit_event_emitter'
import {
  DRIVERS,
  lemonSqueezyEvent,
  paddleEvent,
  polarEvent,
  stripeEvent,
  useProviderEnv,
  type SubscriptionEventInput,
} from '../../functional/helpers/subscription_webhook_fixtures.js'
import { LOCAL_TIER_ID, localSubscription, recordWebhooks } from './helpers/webhook_recorder.js'

/**
 * What a signed webhook of each provider does, step by step: the real providers and the real
 * subscription rules on a recorded database, audit log and hook registry.
 */

const AT = DateTime.utc(2026, 3, 1, 12)
const PERIOD_END = AT.plus({ months: 1 })
const NEXT_PERIOD_END = AT.plus({ months: 2 })
const INPUT: SubscriptionEventInput = {
  subscriptionId: 'sub_1',
  priceId: '101',
  tenantId: 7,
  status: 'active',
  periodEnd: PERIOD_END,
  at: AT,
}
const LOCAL_ROW = {
  tenantId: 7,
  tierId: 1,
  status: 'active' as const,
  expiresAt: PERIOD_END,
}
const FIND = ['tenant context system', 'find subscription']
const FOUND = [...FIND, 'tenant context 7']

function audit(
  provider: string,
  type: EmitOptions['type'],
  resource: EmitOptions['resource'],
  meta: Record<string, unknown>
): Record<string, unknown> {
  return {
    type,
    tenantId: 7,
    actor: { type: 'service', id: provider, ip: null, userAgent: null },
    resource,
    meta,
  }
}

const SUBSCRIPTIONS = [
  {
    provider: 'stripe',
    customerId: 'cus_7',
    price: { amount: 999, currency: 'usd', interval: 'month' },
    idMeta: { stripeSubscriptionId: 'sub_1' },
    statusMeta: { stripeStatus: 'active' },
    updatedPrice: { amount: 999, currency: 'usd', interval: 'month' },
  },
  {
    provider: 'paddle',
    customerId: 'ctm_7',
    price: { amount: '999', currency: 'USD', interval: 'month' },
    idMeta: { paddleSubscriptionId: 'sub_1' },
    statusMeta: { paddleStatus: 'active' },
    updatedPrice: { amount: '999', currency: 'USD', interval: 'month' },
  },
  {
    provider: 'lemonsqueezy',
    customerId: '7',
    price: { amount: 999, currency: 'usd', interval: 'month' },
    idMeta: { lemonSqueezySubscriptionId: 'sub_1' },
    statusMeta: { lemonSqueezyStatus: 'active' },
    updatedPrice: {}, // Its webhooks do not report the price
  },
  {
    provider: 'polar',
    customerId: 'polar_cus_7',
    price: { amount: 999, currency: 'usd', interval: 'month' },
    idMeta: { polarSubscriptionId: 'sub_1' },
    statusMeta: { polarStatus: 'active' },
    updatedPrice: { amount: 999, currency: 'usd', interval: 'month' },
  },
]

/** Payment events, with the details each provider reports. Paddle has no event for a paid one. */
const PAYMENTS = [
  {
    provider: 'stripe',
    failed: stripeEvent('invoice.payment_failed', AT, stripeInvoice('sub_1')),
    failedUnlinked: stripeEvent('invoice.payment_failed', AT, stripeInvoice(null)),
    resource: { type: 'invoice', id: 'in_1' },
    invoiceId: 'in_1',
    failedMeta: { invoiceId: 'in_1' },
    subscriptionMeta: 'stripeSubscriptionId',
    paid: stripeEvent('invoice.payment_succeeded', AT, stripeInvoice('sub_1')),
    paidMeta: { invoiceId: 'in_1' },
  },
  {
    provider: 'paddle',
    failed: paddleEvent('transaction.payment_failed', AT, paddleTransaction('sub_1')),
    failedUnlinked: paddleEvent('transaction.payment_failed', AT, paddleTransaction(null)),
    resource: { type: 'transaction', id: 'txn_1' },
    invoiceId: 'txn_1',
    failedMeta: { transactionId: 'txn_1' },
    subscriptionMeta: 'paddleSubscriptionId',
    paid: null,
    paidMeta: null,
  },
  {
    provider: 'lemonsqueezy',
    failed: lemonSqueezyEvent('subscription_payment_failed', 7, lemonSqueezyInvoice('sub_1')),
    failedUnlinked: lemonSqueezyEvent('subscription_payment_failed', 7, lemonSqueezyInvoice(null)),
    resource: { type: 'subscription_invoice', id: '31' },
    invoiceId: '31',
    failedMeta: { invoiceId: '31' },
    subscriptionMeta: 'lemonSqueezySubscriptionId',
    paid: lemonSqueezyEvent('subscription_payment_success', 7, lemonSqueezyInvoice('sub_1')),
    paidMeta: { invoiceId: '31' },
  },
  {
    provider: 'polar',
    failed: null, // Polar reports no failed payments
    failedUnlinked: null,
    resource: null,
    invoiceId: 'ord_1',
    failedMeta: null,
    subscriptionMeta: null,
    paid: polarEvent('order.paid', AT, {
      id: 'ord_1',
      subscription_id: 'sub_1',
      total_amount: 999,
      currency: 'usd',
      metadata: {},
      subscription: { current_period_end: NEXT_PERIOD_END.toISO() },
    }),
    paidMeta: { orderId: 'ord_1' },
  },
]

function stripeInvoice(subscription: string | null): Record<string, unknown> {
  return {
    id: 'in_1',
    object: 'invoice',
    amount_paid: 999,
    currency: 'usd',
    parent: subscription && { subscription_details: { subscription } },
    lines: { data: [{ period: { end: NEXT_PERIOD_END.toUnixInteger() } }] },
  }
}

function paddleTransaction(subscriptionId: string | null): Record<string, unknown> {
  return { id: 'txn_1', subscription_id: subscriptionId, items: [], payments: [] }
}

function lemonSqueezyInvoice(subscriptionId: string | null): {
  id: string
  type: string
  attributes: Record<string, unknown>
} {
  return {
    id: '31',
    type: 'subscription-invoices',
    attributes: {
      subscription_id: subscriptionId,
      renews_at: NEXT_PERIOD_END.toISO(),
      total: 999,
      currency: 'usd',
    },
  }
}

test.group('Webhook lifecycle', (group) => {
  let restoreEnv: () => void = () => {}

  group.each.setup(() => {
    restoreEnv = useProviderEnv()
  })
  group.each.teardown(() => {
    sinon.restore()
    restoreEnv()
  })

  test('{provider}: a completed checkout creates the subscription and announces it')
    .with(SUBSCRIPTIONS)
    .run(async ({ assert }, { provider, customerId, price, idMeta }) => {
      const recording = recordWebhooks()
      const driver = DRIVERS[provider]()

      const result = await driver.deliver(driver.started(INPUT))

      assert.isTrue(result.processed)
      assert.deepEqual(recording.steps, [
        `lock ${provider}:sub_1`,
        ...FIND,
        'tenant context 7',
        `customer ${customerId} of 7 at ${provider}`,
        'create subscription',
        'commit',
        'audit subscription.create',
        'hook billing:customer_created',
        'hook billing:subscription_created',
      ])
      assert.deepEqual(recording.prices, ['101'])
      const [{ startsAt, expiresAt, ...created }] = recording.created
      assert.deepEqual(created, {
        tenantId: 7,
        tierId: LOCAL_TIER_ID,
        status: 'active',
        cancelAtPeriodEnd: false,
        trialEndsAt: null,
        providerName: provider,
        providerSubscriptionId: 'sub_1',
      })
      assert.isTrue(DateTime.isDateTime(startsAt))
      assert.equal((expiresAt as DateTime).toMillis(), PERIOD_END.toMillis())
      assert.deepEqual(recording.audits as unknown[], [
        audit(
          provider,
          'subscription.create',
          { type: 'subscription', id: 56 },
          { tierId: LOCAL_TIER_ID, ...idMeta }
        ),
      ])
      assert.deepEqual(
        recording.hooks.map(({ payload }) => payload),
        [
          { tenantId: 7, customerId },
          {
            tenantId: 7,
            subscriptionId: 56,
            tierId: LOCAL_TIER_ID,
            providerSubscriptionId: 'sub_1',
            ...price,
          },
        ]
      )
    })

  test('{provider}: an update changes the subscription and announces it')
    .with(SUBSCRIPTIONS)
    .run(async ({ assert }, { provider, statusMeta, updatedPrice }) => {
      const recording = recordWebhooks((calls) => localSubscription(calls, LOCAL_ROW))
      const driver = DRIVERS[provider]()

      await driver.deliver(driver.updated({ ...INPUT, periodEnd: NEXT_PERIOD_END }))

      assert.deepEqual(recording.steps, [
        `lock ${provider}:sub_1`,
        ...FOUND,
        'save active',
        'commit',
        'audit subscription.update',
        'hook billing:subscription_updated',
      ])
      assert.deepEqual(recording.audits as unknown[], [
        audit(
          provider,
          'subscription.update',
          { type: 'subscription', id: 55 },
          { status: 'active', ...statusMeta }
        ),
      ])
      assert.deepEqual(recording.hooks[0].payload, {
        tenantId: 7,
        subscriptionId: 55,
        status: 'active',
        previousStatus: 'active',
        tierId: LOCAL_TIER_ID,
        ...updatedPrice,
      })
    })

  test('{provider}: the end of a subscription moves the tenant to the free tier')
    .with(SUBSCRIPTIONS)
    .run(async ({ assert }, { provider, idMeta }) => {
      const recording = recordWebhooks((calls) => localSubscription(calls, LOCAL_ROW))
      const driver = DRIVERS[provider]()

      await driver.deliver(driver.ended(INPUT))

      assert.deepEqual(recording.steps, [
        `lock ${provider}:sub_1`,
        ...FOUND,
        'save cancelled',
        'free tier for 7',
        'commit',
        'audit subscription.cancel',
        'hook billing:subscription_cancelled',
      ])
      assert.deepEqual(recording.audits as unknown[], [
        audit(provider, 'subscription.cancel', { type: 'subscription', id: 55 }, idMeta),
      ])
      assert.deepEqual(recording.hooks[0].payload, { tenantId: 7, subscriptionId: 55, tierId: 1 })
    })

  test('{provider}: events of a subscription we do not know change nothing')
    .with(SUBSCRIPTIONS)
    .run(async ({ assert }, { provider }) => {
      const recording = recordWebhooks()
      const driver = DRIVERS[provider]()

      await driver.deliver(driver.updated(INPUT))
      await driver.deliver(driver.ended(INPUT))

      const ignored = [`lock ${provider}:sub_1`, ...FIND, 'commit']
      assert.deepEqual(recording.steps, [...ignored, ...ignored])
    })

  test('{provider}: a late end of a subscription that is active again is not announced')
    .with(SUBSCRIPTIONS)
    .run(async ({ assert }, { provider }) => {
      const recording = recordWebhooks((calls) => localSubscription(calls, LOCAL_ROW))
      recording.isOutdated.resolves(true)
      const driver = DRIVERS[provider]()

      await driver.deliver(driver.ended(INPUT))

      assert.deepEqual(recording.steps, [`lock ${provider}:sub_1`, ...FOUND, 'commit'])
    })

  test('{provider}: a failed payment names the tenant')
    .with(PAYMENTS.filter(({ failed }) => failed))
    .run(async ({ assert }, payment) => {
      const { provider, resource, invoiceId, failedMeta, subscriptionMeta } = payment
      const recording = recordWebhooks((calls) => localSubscription(calls, LOCAL_ROW))

      await DRIVERS[provider]().deliver(payment.failed!)

      assert.deepEqual(recording.steps, [
        ...FOUND,
        'commit',
        'audit billing.payment.failure',
        'hook billing:payment_failed',
      ])
      assert.deepEqual(recording.audits as unknown[], [
        audit(provider, 'billing.payment.failure', resource as EmitOptions['resource'], {
          ...failedMeta,
          [subscriptionMeta!]: 'sub_1',
        }),
      ])
      assert.deepEqual(recording.hooks[0].payload, {
        tenantId: 7,
        subscriptionId: 'sub_1',
        invoiceId,
      })
    })

  test('{provider}: a failed payment without a known subscription is still announced')
    .with(PAYMENTS.filter(({ failed }) => failed))
    .run(async ({ assert }, payment) => {
      const { provider, resource, invoiceId, failedMeta, subscriptionMeta } = payment
      const recording = recordWebhooks()
      const driver = DRIVERS[provider]()

      await driver.deliver(payment.failed!)
      await driver.deliver(payment.failedUnlinked!)

      const announced = ['commit', 'audit billing.payment.failure', 'hook billing:payment_failed']
      assert.deepEqual(recording.steps, [...FIND, ...announced, ...announced])
      const event = audit(provider, 'billing.payment.failure', undefined, {})
      assert.deepEqual(recording.audits as unknown[], [
        {
          ...event,
          tenantId: null,
          resource,
          meta: { ...failedMeta, [subscriptionMeta!]: 'sub_1' },
        },
        { ...event, tenantId: null, meta: { ...failedMeta, [subscriptionMeta!]: null } },
      ])
      assert.deepEqual(
        recording.hooks.map(({ payload }) => payload),
        [
          { tenantId: null, subscriptionId: 'sub_1', invoiceId },
          { tenantId: null, subscriptionId: null, invoiceId },
        ]
      )
    })

  test('{provider}: a paid invoice extends the period')
    .with(PAYMENTS.filter(({ paid }) => paid))
    .run(async ({ assert }, { provider, paid, invoiceId, paidMeta }) => {
      const recording = recordWebhooks((calls) => localSubscription(calls, LOCAL_ROW))

      await DRIVERS[provider]().deliver(paid!)

      assert.deepEqual(recording.steps, [
        ...FOUND,
        'save active',
        'commit',
        'audit billing.payment.success',
        'hook billing:invoice_paid',
      ])
      assert.deepEqual(recording.audits as unknown[], [
        audit(
          provider,
          'billing.payment.success',
          { type: 'subscription', id: 55 },
          { ...paidMeta, amountPaid: 999 }
        ),
      ])
      assert.deepEqual(recording.hooks[0].payload, {
        tenantId: 7,
        subscriptionId: 55,
        amountPaid: 999,
        currency: 'usd',
        invoiceId,
      })
    })
})
