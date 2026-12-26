import { test } from '@japa/runner'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import logger from '@adonisjs/core/services/logger'
import { hookRegistry } from '@saas/plugins-core'
import DiscountCode from '#models/discount_code'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import { truncateAllTables } from '../bootstrap.js'
import { adminDb, createTenant, uniqueId } from './helpers/plugin_purchase_fixtures.js'
import {
  cancelledAtProvider,
  createSubscriptionPrice,
  deliverPaddle,
  DRIVERS,
  lemonSqueezyEvent,
  lemonSqueezyPaused,
  paddleSubscriptionEvent,
  paddleTransactionCompleted,
  polarCheckout,
  polarEvent,
  stripeEvent,
  useProviderEnv,
  type ProviderDriver,
  type SubscriptionEventInput,
} from './helpers/subscription_webhook_fixtures.js'

const START = DateTime.utc(2026, 3, 1, 12)
const PERIOD_END = START.plus({ months: 1 })
const NEXT_PERIOD_END = START.plus({ months: 2 })

const BILLING_HOOKS = [
  'billing:customer_created',
  'billing:subscription_created',
  'billing:subscription_updated',
  'billing:subscription_cancelled',
  'billing:payment_failed',
  'billing:invoice_paid',
] as const

type HookCall = { hook: string; payload: Record<string, unknown> }
type SubscriptionRow = {
  id: number
  tier_id: number
  status: string
  expires_at: Date | null
  cancel_at_period_end: boolean
  pause_at_period_end: boolean
  provider_subscription_id: string | null
}

let hookCalls: HookCall[] = []

/** Hooks run after the webhook result is returned */
async function calledHooks(hook: string): Promise<Array<Record<string, unknown>>> {
  await new Promise((resolve) => setTimeout(resolve, 20))
  return hookCalls.filter((call) => call.hook === hook).map((call) => call.payload)
}

async function subscriptionRows(tenantId: number): Promise<SubscriptionRow[]> {
  return adminDb().from('subscriptions').where('tenant_id', tenantId).orderBy('id', 'asc')
}

async function activeRows(tenantId: number): Promise<SubscriptionRow[]> {
  const rows = await subscriptionRows(tenantId)
  return rows.filter((row) => row.status === 'active')
}

async function activeTiers(tenantId: number): Promise<number[]> {
  const rows = await activeRows(tenantId)
  return rows.map((row) => row.tier_id)
}

async function activeProviderIds(tenantId: number): Promise<Array<string | null>> {
  const rows = await activeRows(tenantId)
  return rows.map((row) => row.provider_subscription_id)
}

async function providerRow(subscriptionId: string): Promise<SubscriptionRow> {
  return adminDb()
    .from('subscriptions')
    .where('provider_subscription_id', subscriptionId)
    .firstOrFail()
}

async function providerRowStatus(subscriptionId: string): Promise<string> {
  const row = await providerRow(subscriptionId)
  return row.status
}

async function providerRowExpiry(subscriptionId: string): Promise<number | undefined> {
  const row = await providerRow(subscriptionId)
  return row.expires_at?.getTime()
}

/** Subscriptions that are cancelled at the provider when the tenant buys again or leaves */
async function billedIds(tenantId: number): Promise<Array<string | null>> {
  const rows = await adminDb().transaction((trx) => Subscription.getBilledByProvider(tenantId, trx))
  return rows.map((row) => row.providerSubscriptionId)
}

/** A tenant on the free tier, about to buy tier1 */
async function createBuyer(provider: string): Promise<{
  input: SubscriptionEventInput
  tenantId: number
  tierId: number
  freeTierId: number
}> {
  const { tenant } = await createTenant()
  await adminDb().from('subscriptions').where('tenant_id', tenant.id).delete()
  const freeTier = await SubscriptionTier.findBySlugOrFail('free')
  await Subscription.createForTenant(tenant.id, freeTier.id)
  const { priceId, tierId } = await createSubscriptionPrice(provider, 'tier1')
  const input = {
    subscriptionId: `sub_${uniqueId()}`,
    priceId,
    tenantId: tenant.id,
    status: 'active',
    periodEnd: PERIOD_END,
    at: START,
  }
  return { input, tenantId: tenant.id, tierId, freeTierId: freeTier.id }
}

type TestGroup = Parameters<NonNullable<Parameters<typeof test.group>[1]>>[0]

function setupWebhookGroup(group: TestGroup): void {
  let restoreEnv: () => void = () => {}
  let unregister: Array<() => void> = []

  group.each.setup(async () => {
    await truncateAllTables()
    restoreEnv = useProviderEnv()
    hookCalls = []
    unregister = BILLING_HOOKS.map((hook) =>
      hookRegistry.registerAction(hook, (payload) => {
        hookCalls.push({ hook, payload: payload as Record<string, unknown> })
      })
    )
  })

  group.each.teardown(() => {
    sinon.restore()
    unregister.forEach((fn) => fn())
    restoreEnv()
  })
}

for (const [name, createDriver] of Object.entries(DRIVERS)) {
  test.group(`Subscription webhooks - ${name}`, (group) => {
    let driver: ProviderDriver

    setupWebhookGroup(group)
    group.each.setup(() => {
      driver = createDriver()
    })

    test('a completed checkout replaces the free tier until the end of the period', async ({
      assert,
    }) => {
      const { input, tenantId, tierId } = await createBuyer(name)

      const result = await driver.deliver(driver.started(input))

      assert.isTrue(result.processed)
      const active = await activeRows(tenantId)
      assert.lengthOf(active, 1)
      assert.equal(active[0].provider_subscription_id, input.subscriptionId)
      assert.equal(active[0].tier_id, tierId)
      assert.equal(active[0].expires_at?.getTime(), PERIOD_END.toMillis())
      assert.isFalse(active[0].cancel_at_period_end)
      const customers = await adminDb().from('payment_customers').where('tenant_id', tenantId)
      assert.deepEqual(
        customers.map((row) => row.provider),
        [name]
      )
      const created = await calledHooks('billing:subscription_created')
      assert.deepEqual(
        created.map((payload) => [payload.tenantId, payload.providerSubscriptionId]),
        [[tenantId, input.subscriptionId]]
      )
    })

    // Only their checkouts start the trials that the application limits to one per tenant
    if (name === 'stripe' || name === 'polar') {
      test('a checkout that starts a trial records it, so the tenant gets no other', async ({
        assert,
      }) => {
        const { input, tenantId } = await createBuyer(name)
        assert.isFalse(await Subscription.hasHadTrial(tenantId))

        await driver.deliver(driver.started({ ...input, status: 'trialing', trialEnd: PERIOD_END }))

        const row = await adminDb()
          .from('subscriptions')
          .where('provider_subscription_id', input.subscriptionId)
          .firstOrFail()
        assert.equal(row.status, 'active')
        assert.equal(row.trial_ends_at.getTime(), PERIOD_END.toMillis())
        assert.isTrue(await Subscription.hasHadTrial(tenantId))
      })

      test('a checkout without a trial records none', async ({ assert }) => {
        const { input, tenantId } = await createBuyer(name)

        await driver.deliver(driver.started(input))

        assert.isFalse(await Subscription.hasHadTrial(tenantId))
      })
    }

    // A completed Paddle transaction has always been paid
    if (name !== 'paddle') {
      test('a checkout that did not lead to an active subscription gives no access', async ({
        assert,
      }) => {
        const { input, tenantId, freeTierId } = await createBuyer(name)
        await driver.deliver(driver.started({ ...input, status: driver.unpaidStatus }))

        const active = await activeRows(tenantId)
        assert.deepEqual(
          active.map((row) => row.tier_id),
          [freeTierId]
        )
        assert.isEmpty(await calledHooks('billing:subscription_created'))

        // Paid later
        const paidAt = START.plus({ hours: 1 })
        await driver.deliver(driver.updated({ ...input, at: paidAt }))
        assert.deepEqual(await activeProviderIds(tenantId), [input.subscriptionId])
      })
    }

    // One test per status: each starts from an empty database and keeps its own time limit
    for (const [providerStatus, expected] of Object.entries(createDriver().statuses)) {
      test(`maps the provider status ${providerStatus} to ${expected}`, async ({ assert }) => {
        const { input, tenantId, freeTierId } = await createBuyer(name)
        await driver.deliver(driver.started(input))
        await driver.deliver(
          driver.updated({ ...input, status: providerStatus, at: START.plus({ days: 1 }) })
        )

        const row = await providerRow(input.subscriptionId)
        assert.equal(row.status, expected)
        const active = await activeRows(tenantId)
        assert.lengthOf(active, 1)
        if (expected !== 'active') {
          assert.equal(active[0].tier_id, freeTierId)
        }
      })
    }

    test('reports the status the subscription had before the update', async ({ assert }) => {
      const { input } = await createBuyer(name)
      await driver.deliver(driver.started(input))
      const at = START.plus({ days: 1 })
      await driver.deliver(driver.updated({ ...input, status: driver.unpaidStatus, at }))

      const updates = await calledHooks('billing:subscription_updated')
      assert.lengthOf(updates, 1)
      assert.equal(updates[0].previousStatus, 'active')
      assert.equal(updates[0].status, driver.statuses[driver.unpaidStatus])
    })

    test('ignores an update that is older than one already applied', async ({ assert }) => {
      const { input } = await createBuyer(name)
      await driver.deliver(driver.started(input))
      const older = driver.updated({
        ...input,
        status: driver.unpaidStatus,
        at: START.plus({ days: 1 }),
      })
      const newer = driver.updated({
        ...input,
        periodEnd: NEXT_PERIOD_END,
        at: START.plus({ days: 2 }),
      })

      await driver.deliver(newer)
      await driver.deliver(older)

      const row = await providerRow(input.subscriptionId)
      assert.equal(row.status, 'active')
      assert.equal(row.expires_at?.getTime(), NEXT_PERIOD_END.toMillis())
    })

    test('an ended subscription is not revived by a late update', async ({ assert }) => {
      const { input, tenantId, freeTierId } = await createBuyer(name)
      await driver.deliver(driver.started(input))
      await driver.deliver(driver.ended({ ...input, at: PERIOD_END }))
      // Some providers only report whole seconds, so also try the same instant
      await driver.deliver(driver.updated({ ...input, at: PERIOD_END.minus({ days: 1 }) }))
      await driver.deliver(driver.updated({ ...input, at: PERIOD_END }))

      assert.equal(await providerRowStatus(input.subscriptionId), 'cancelled')
      assert.deepEqual(await activeTiers(tenantId), [freeTierId])
    })

    test('a scheduled cancellation keeps access until the subscription ends', async ({
      assert,
    }) => {
      const { input, tenantId, freeTierId } = await createBuyer(name)
      await driver.deliver(driver.started(input))
      const at = START.plus({ days: 1 })
      await driver.deliver(driver.cancellationScheduled({ ...input, at }))

      const [scheduled] = await activeRows(tenantId)
      assert.equal(scheduled.provider_subscription_id, input.subscriptionId)
      assert.equal(scheduled.expires_at?.getTime(), PERIOD_END.toMillis())
      assert.isTrue(scheduled.cancel_at_period_end)
      assert.isEmpty(await calledHooks('billing:subscription_cancelled'))

      await driver.deliver(driver.ended({ ...input, at: PERIOD_END }))

      assert.deepEqual(await activeTiers(tenantId), [freeTierId])
      assert.lengthOf(await calledHooks('billing:subscription_cancelled'), 1)
    })

    test('a revoked cancellation lets the subscription renew again', async ({ assert }) => {
      const { input } = await createBuyer(name)
      await driver.deliver(driver.started(input))
      const cancelled = driver.cancellationScheduled({ ...input, at: START.plus({ days: 1 }) })
      await driver.deliver(driver.cancellationRevoked({ ...input, at: START.plus({ days: 2 }) }))
      // Delivered late: the customer has already changed their mind
      await driver.deliver(cancelled)

      const row = await providerRow(input.subscriptionId)
      assert.equal(row.status, 'active')
      assert.isFalse(row.cancel_at_period_end)
    })

    test('events of a replaced subscription do not touch the new one', async ({ assert }) => {
      const { input, tenantId } = await createBuyer(name)
      await driver.deliver(driver.started(input))
      const upgrade = await createSubscriptionPrice(name, 'tier2')
      const replacement = {
        ...input,
        subscriptionId: `sub_${uniqueId()}`,
        priceId: upgrade.priceId,
        at: START.plus({ days: 1 }),
      }
      await driver.deliver(driver.started(replacement))

      await driver.deliver(driver.updated({ ...input, at: START.plus({ days: 2 }) }))
      await driver.deliver(driver.ended({ ...input, at: START.plus({ days: 3 }) }))

      const active = await activeRows(tenantId)
      assert.deepEqual(
        active.map((row) => [row.provider_subscription_id, row.tier_id]),
        [[replacement.subscriptionId, upgrade.tierId]]
      )
      // The first one must not be billed again
      assert.deepEqual(cancelledAtProvider, [input.subscriptionId])
    })

    test('a replaced subscription is found until the provider confirms its cancellation', async ({
      assert,
    }) => {
      const { input, tenantId } = await createBuyer(name)
      const replacement = { ...input, subscriptionId: `sub_${uniqueId()}` }
      const both = [input.subscriptionId, replacement.subscriptionId]
      await driver.deliver(driver.started(input))
      await driver.deliver(driver.started({ ...replacement, at: START.plus({ days: 1 }) }))
      assert.sameMembers(await billedIds(tenantId), both)

      await driver.deliver(driver.cancellationScheduled({ ...input, at: START.plus({ days: 2 }) }))
      assert.deepEqual(await billedIds(tenantId), [replacement.subscriptionId])

      // The customer takes the cancellation back at the provider
      await driver.deliver(driver.cancellationRevoked({ ...input, at: START.plus({ days: 3 }) }))
      assert.sameMembers(await billedIds(tenantId), both)
      const row = await providerRow(input.subscriptionId)
      assert.equal(row.status, 'cancelled')
      assert.isFalse(row.cancel_at_period_end)

      await driver.deliver(driver.ended({ ...input, at: START.plus({ days: 4 }) }))
      assert.deepEqual(await billedIds(tenantId), [replacement.subscriptionId])
      assert.deepEqual(await activeProviderIds(tenantId), [replacement.subscriptionId])
    })

    test('two checkouts paid at the same moment leave one subscription', async ({ assert }) => {
      const { input, tenantId } = await createBuyer(name)
      const second = { ...input, subscriptionId: `sub_${uniqueId()}` }

      await Promise.all([
        driver.deliver(driver.started(input)),
        driver.deliver(driver.started(second)),
      ])

      const active = await activeProviderIds(tenantId)
      assert.lengthOf(active, 1)
      assert.sameMembers(
        [...active, ...cancelledAtProvider],
        [input.subscriptionId, second.subscriptionId]
      )
      assert.lengthOf(await adminDb().from('payment_customers').where('tenant_id', tenantId), 1)
    })

    test('the discount code of a paid checkout is used exactly once', async ({ assert }) => {
      const { input, tenantId } = await createBuyer(name)
      const code = await DiscountCode.create({
        code: `SAVE${uniqueId()}`,
        discountType: 'percent',
        discountValue: 20,
        timesUsed: 0,
        isActive: true,
      })
      // The user no longer exists, which must not stop the subscription
      const metadata = { discount_code_id: String(code.id), discount_used_by: '999999' }
      const payload = driver.started({ ...input, metadata })

      await driver.deliver(payload)
      await driver.deliver(payload)
      await driver.deliver(driver.started({ ...input, metadata, at: START.plus({ hours: 1 }) }))

      const usages = await adminDb().from('discount_code_usages').where('tenant_id', tenantId)
      assert.deepEqual(
        usages.map((usage) => [usage.discount_code_id, usage.user_id]),
        [[code.id, null]]
      )
      await code.refresh()
      assert.equal(code.timesUsed, 1)
    })

    test('a deleted discount code does not stop a paid subscription', async ({ assert }) => {
      const { input, tenantId } = await createBuyer(name)
      const metadata = { discount_code_id: '999999', discount_used_by: '1' }

      await driver.deliver(driver.started({ ...input, metadata }))

      assert.deepEqual(await activeProviderIds(tenantId), [input.subscriptionId])
      assert.isEmpty(await adminDb().from('discount_code_usages'))
    })

    test('two workspaces of one customer can both subscribe', async ({ assert }) => {
      const first = await createBuyer(name)
      const { tenant } = await createTenant()
      const second = {
        ...first.input,
        subscriptionId: `sub_${uniqueId()}`,
        tenantId: tenant.id,
        customerId: '4242',
      }

      await driver.deliver(driver.started({ ...first.input, customerId: '4242' }))
      await driver.deliver(driver.started(second))

      assert.deepEqual(await activeProviderIds(first.tenantId), [first.input.subscriptionId])
      assert.deepEqual(await activeProviderIds(tenant.id), [second.subscriptionId])
    })

    test('a renewal restores a subscription that was expired locally', async ({ assert }) => {
      const { input, tenantId } = await createBuyer(name)
      await driver.deliver(driver.started(input))
      const row = await Subscription.findByOrFail('providerSubscriptionId', input.subscriptionId)
      row.status = 'expired'
      await row.save()
      await Subscription.downgradeTenantToFree(tenantId)

      await driver.deliver(driver.updated({ ...input, periodEnd: NEXT_PERIOD_END, at: PERIOD_END }))

      const active = await activeRows(tenantId)
      assert.lengthOf(active, 1)
      assert.equal(active[0].provider_subscription_id, input.subscriptionId)
      assert.equal(active[0].expires_at?.getTime(), NEXT_PERIOD_END.toMillis())
    })

    test('concurrent deliveries of one event are applied and announced once', async ({
      assert,
    }) => {
      const { input, tenantId } = await createBuyer(name)
      const payload = driver.started(input)

      const results = await Promise.all([driver.deliver(payload), driver.deliver(payload)])

      assert.deepEqual(results.map((result) => result.processed).sort(), [false, true])
      assert.lengthOf(await activeRows(tenantId), 1)
      assert.lengthOf(await calledHooks('billing:subscription_created'), 1)
      assert.lengthOf(await calledHooks('billing:customer_created'), 1)
    })

    test('a failed event leaves no trace and succeeds when it is sent again', async ({
      assert,
    }) => {
      const { input, tenantId, freeTierId } = await createBuyer(name)
      const payload = driver.started(input)

      const create = sinon.stub(Subscription, 'create').rejects(new Error('write failed'))
      await assert.rejects(() => driver.deliver(payload), 'write failed')
      create.restore()

      assert.isEmpty(await adminDb().from('payment_customers'))
      assert.isEmpty(await adminDb().from('processed_webhook_events'))
      assert.deepEqual(await activeTiers(tenantId), [freeTierId])
      assert.isEmpty(await calledHooks('billing:customer_created'))

      const retried = await driver.deliver(payload)
      assert.isTrue(retried.processed)
      assert.deepEqual(await activeProviderIds(tenantId), [input.subscriptionId])
    })
  })
}

/** A pause with a resume date, as each provider that has one reports it */
const PAUSED: Record<string, (input: SubscriptionEventInput) => string> = {
  paddle: (input) =>
    paddleSubscriptionEvent('subscription.updated', { ...input, status: 'paused' }, 'resume'),
  lemonsqueezy: (input) => lemonSqueezyPaused(input, 'void'),
}

for (const [name, paused] of Object.entries(PAUSED)) {
  test.group(`Subscription webhooks - ${name} pause`, (group) => {
    let driver: ProviderDriver

    setupWebhookGroup(group)
    group.each.setup(() => {
      driver = DRIVERS[name]()
    })

    async function createPaused(): Promise<Awaited<ReturnType<typeof createBuyer>>> {
      const buyer = await createBuyer(name)
      await driver.deliver(driver.started(buyer.input))
      await driver.deliver(paused({ ...buyer.input, at: START.plus({ days: 1 }) }))
      return buyer
    }

    test('a paused subscription gives no access and can be billed again', async ({ assert }) => {
      const { input, tenantId, freeTierId } = await createPaused()

      assert.deepEqual(await activeTiers(tenantId), [freeTierId])
      assert.deepEqual(await billedIds(tenantId), [input.subscriptionId])

      await driver.deliver(driver.updated({ ...input, at: START.plus({ days: 2 }) }))

      assert.deepEqual(await activeProviderIds(tenantId), [input.subscriptionId])
      const row = await providerRow(input.subscriptionId)
      assert.isFalse(row.pause_at_period_end)
    })

    test('a paused subscription that ends is not billed any more', async ({ assert }) => {
      const { input, tenantId } = await createPaused()

      await driver.deliver(driver.ended({ ...input, at: START.plus({ days: 2 }) }))

      assert.isEmpty(await billedIds(tenantId))
    })

    test('buying another plan stops the paused subscription', async ({ assert }) => {
      const { input, tenantId } = await createPaused()
      const replacement = { ...input, subscriptionId: `sub_${uniqueId()}` }

      await driver.deliver(driver.started({ ...replacement, at: START.plus({ days: 2 }) }))

      assert.deepEqual(cancelledAtProvider, [input.subscriptionId])
      assert.deepEqual(await activeProviderIds(tenantId), [replacement.subscriptionId])
    })

    test('a replaced subscription that bills again is reported until it is cancelled', async ({
      assert,
    }) => {
      const { input, tenantId } = await createPaused()
      const replacement = { ...input, subscriptionId: `sub_${uniqueId()}` }
      await driver.deliver(driver.started({ ...replacement, at: START.plus({ days: 2 }) }))
      const logError = sinon.stub(logger, 'error')

      await driver.deliver(driver.updated({ ...input, at: START.plus({ days: 3 }) }))

      assert.isTrue(logError.calledOnce)
      const [details, message] = logError.firstCall.args as unknown as [unknown, string]
      assert.deepEqual(details, {
        tenantId,
        providerName: name,
        providerSubscriptionId: input.subscriptionId,
      })
      assert.match(message, /still billed/)
      // Still found when the workspace is deleted
      assert.includeMembers(await billedIds(tenantId), [input.subscriptionId])

      await driver.deliver(driver.cancellationScheduled({ ...input, at: START.plus({ days: 4 }) }))

      assert.isTrue(logError.calledOnce)
      assert.deepEqual(await billedIds(tenantId), [replacement.subscriptionId])
      assert.deepEqual(await activeProviderIds(tenantId), [replacement.subscriptionId])
    })
  })
}

test.group('Subscription webhooks - Stripe invoices', (group) => {
  setupWebhookGroup(group)

  function invoice(subscriptionId: string, periodEnd: DateTime): Record<string, unknown> {
    return {
      id: `in_${uniqueId()}`,
      object: 'invoice',
      amount_paid: 999,
      currency: 'usd',
      parent: {
        type: 'subscription_details',
        subscription_details: { subscription: subscriptionId },
      },
      lines: { data: [{ period: { end: periodEnd.toUnixInteger() } }] },
    }
  }

  test('a paid invoice extends the period and never shortens it', async ({ assert }) => {
    const driver = DRIVERS.stripe()
    const { input, tenantId } = await createBuyer('stripe')
    await driver.deliver(driver.started(input))

    for (const periodEnd of [NEXT_PERIOD_END, PERIOD_END]) {
      const paid = invoice(input.subscriptionId, periodEnd)
      await driver.deliver(stripeEvent('invoice.payment_succeeded', PERIOD_END, paid))
      const row = await providerRow(input.subscriptionId)
      assert.equal(row.expires_at?.getTime(), NEXT_PERIOD_END.toMillis())
    }
    const calls = await calledHooks('billing:invoice_paid')
    assert.deepEqual(
      calls.map((payload) => payload.tenantId),
      [tenantId, tenantId]
    )
  })

  test('a failed payment names the tenant and keeps access', async ({ assert }) => {
    const driver = DRIVERS.stripe()
    const { input, tenantId } = await createBuyer('stripe')
    await driver.deliver(driver.started(input))

    const failed = invoice(input.subscriptionId, NEXT_PERIOD_END)
    await driver.deliver(stripeEvent('invoice.payment_failed', PERIOD_END, failed))

    const [call] = await calledHooks('billing:payment_failed')
    assert.equal(call.tenantId, tenantId)
    assert.equal(call.subscriptionId, input.subscriptionId)
    assert.equal(await providerRowStatus(input.subscriptionId), 'active')
  })
})

test.group('Subscription webhooks - Paddle transactions', (group) => {
  setupWebhookGroup(group)

  test('a renewal transaction does not create a second subscription', async ({ assert }) => {
    const { input, tenantId } = await createBuyer('paddle')
    await deliverPaddle(paddleTransactionCompleted(input))
    const renewal = await deliverPaddle(
      paddleTransactionCompleted({
        ...input,
        origin: 'subscription_recurring',
        periodEnd: NEXT_PERIOD_END,
        at: PERIOD_END,
      })
    )

    assert.isTrue(renewal.processed)
    const rows = await subscriptionRows(tenantId)
    assert.lengthOf(
      rows.filter((row) => row.provider_subscription_id === input.subscriptionId),
      1
    )
    assert.lengthOf(await calledHooks('billing:subscription_created'), 1)
  })

  test('a one-off transaction is acknowledged without a subscription', async ({ assert }) => {
    const { input, tenantId, freeTierId } = await createBuyer('paddle')

    const result = await deliverPaddle(
      paddleTransactionCompleted({ ...input, subscriptionId: null })
    )

    assert.isTrue(result.processed)
    assert.deepEqual(await activeTiers(tenantId), [freeTierId])
  })

  test('a subscription that ended before its checkout was delivered gives no access', async ({
    assert,
  }) => {
    const driver = DRIVERS.paddle()
    const { input, tenantId, freeTierId } = await createBuyer('paddle')
    await driver.deliver(driver.ended({ ...input, at: START.plus({ hours: 1 }) }))
    await driver.deliver(driver.started(input))

    assert.equal(await providerRowStatus(input.subscriptionId), 'cancelled')
    assert.deepEqual(await activeTiers(tenantId), [freeTierId])
  })

  test('accepts a delayed delivery within the tolerance and rejects an old one', async ({
    assert,
  }) => {
    const { input } = await createBuyer('paddle')
    const payload = paddleTransactionCompleted(input)

    await assert.rejects(() => deliverPaddle(payload, 3600), /Invalid webhook signature/)
    const delayed = await deliverPaddle(payload, 60)
    assert.isTrue(delayed.processed)
  })
})

test.group('Subscription webhooks - LemonSqueezy free pause', (group) => {
  setupWebhookGroup(group)

  test('a pause that only stops the payments keeps the access', async ({ assert }) => {
    const driver = DRIVERS.lemonsqueezy()
    const { input, tenantId, tierId } = await createBuyer('lemonsqueezy')
    await driver.deliver(driver.started(input))

    await driver.deliver(lemonSqueezyPaused({ ...input, at: START.plus({ days: 1 }) }, 'free'))

    const active = await activeRows(tenantId)
    assert.deepEqual(
      active.map((row) => [row.provider_subscription_id, row.tier_id, row.pause_at_period_end]),
      [[input.subscriptionId, tierId, false]]
    )
  })
})

test.group('Subscription webhooks - LemonSqueezy orders', (group) => {
  setupWebhookGroup(group)

  test('the order of a subscription is acknowledged and provisions nothing', async ({ assert }) => {
    const driver = DRIVERS.lemonsqueezy()
    const { input, tenantId, freeTierId } = await createBuyer('lemonsqueezy')

    const result = await driver.deliver(
      lemonSqueezyEvent('order_created', tenantId, {
        id: '9001',
        type: 'orders',
        attributes: {
          customer_id: tenantId,
          status: 'paid',
          total: 999,
          currency: 'USD',
          first_order_item: { id: 1, order_id: 9001, variant_id: Number(input.priceId) },
        },
      })
    )

    assert.isTrue(result.processed)
    assert.deepEqual(await activeTiers(tenantId), [freeTierId])
  })
})

test.group('Subscription webhooks - Polar checkouts and orders', (group) => {
  setupWebhookGroup(group)

  test('only a succeeded checkout gives access, and only once', async ({ assert }) => {
    const driver = DRIVERS.polar()
    const { input, tenantId, freeTierId } = await createBuyer('polar')

    await driver.deliver(polarEvent('checkout.created', START, polarCheckout(input, 'open')))
    await driver.deliver(polarEvent('checkout.updated', START, polarCheckout(input, 'confirmed')))
    assert.deepEqual(await activeTiers(tenantId), [freeTierId])

    await driver.deliver(driver.started(input))
    await driver.deliver(driver.started({ ...input, at: START.plus({ minutes: 1 }) }))
    assert.deepEqual(await activeProviderIds(tenantId), [input.subscriptionId])
    assert.lengthOf(await calledHooks('billing:subscription_created'), 1)
  })

  test('order.paid extends the period; order.created does not', async ({ assert }) => {
    const driver = DRIVERS.polar()
    const { input } = await createBuyer('polar')
    await driver.deliver(driver.started(input))
    const order = {
      id: `ord_${uniqueId()}`,
      subscription_id: input.subscriptionId,
      total_amount: 1199,
      net_amount: 999,
      currency: 'usd',
      metadata: {},
      subscription: { current_period_end: NEXT_PERIOD_END.toISO() },
    }

    const pending = { ...order, status: 'pending' }
    await driver.deliver(polarEvent('order.created', PERIOD_END, pending))
    assert.isEmpty(await calledHooks('billing:invoice_paid'))
    assert.equal(await providerRowExpiry(input.subscriptionId), PERIOD_END.toMillis())

    await driver.deliver(polarEvent('order.paid', PERIOD_END, { ...order, status: 'paid' }))
    const [paid] = await calledHooks('billing:invoice_paid')
    assert.equal(paid.amountPaid, 1199)
    assert.equal(await providerRowExpiry(input.subscriptionId), NEXT_PERIOD_END.toMillis())
  })
})
