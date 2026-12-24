import { test } from '@japa/runner'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import Price from '#models/price'
import ProcessedWebhookEvent from '#models/processed_webhook_event'
import Subscription from '#models/subscription'
import {
  DRIVERS,
  paddleSubscriptionEvent,
  stripeEvent,
  stripeSubscription,
  useProviderEnv,
  type SubscriptionEventInput,
} from '../functional/helpers/subscription_webhook_fixtures.js'

/** Which provider fields mean that a subscription ends instead of renewing. The DB is mocked. */
test.group('Scheduled cancellation per provider', (group) => {
  let restoreEnv: () => void
  let row: Subscription

  group.each.setup(() => {
    restoreEnv = useProviderEnv()
    row = new Subscription()
    row.merge({ id: 1, tenantId: 7, tierId: 2, status: 'active', cancelAtPeriodEnd: false })
    sinon.stub(row, 'save').resolves(row)
    const trx = { rawQuery: sinon.stub().resolves(), after: sinon.stub() }
    sinon
      .stub(db, 'transaction')
      .callsFake((async (callback: (client: never) => Promise<unknown>) =>
        callback(trx as never)) as typeof db.transaction)
    sinon.stub(ProcessedWebhookEvent, 'claim').resolves(true)
    sinon.stub(ProcessedWebhookEvent, 'isOutdated').resolves(false)
    sinon.stub(Price, 'findByProviderPriceId').resolves(null)
    const query = {
      where: sinon.stub().returnsThis(),
      forUpdate: sinon.stub().returnsThis(),
      first: sinon.stub().resolves(row),
    }
    sinon.stub(Subscription, 'query').returns(query as never)
  })
  group.each.teardown(() => {
    sinon.restore()
    restoreEnv()
  })

  function createInput(): SubscriptionEventInput {
    const at = DateTime.utc(2026, 3, 1, 12)
    return {
      subscriptionId: 'sub_1',
      priceId: '31',
      tenantId: 7,
      status: 'active',
      periodEnd: at.plus({ months: 1 }),
      at,
    }
  }

  for (const [name, createDriver] of Object.entries(DRIVERS)) {
    test(`${name}: scheduled, then revoked`, async ({ assert }) => {
      const driver = createDriver()
      const input = createInput()

      await driver.deliver(driver.cancellationScheduled(input))
      assert.isTrue(row.cancelAtPeriodEnd)
      assert.equal(row.status, 'active')

      await driver.deliver(driver.cancellationRevoked(input))
      assert.isFalse(row.cancelAtPeriodEnd)

      row.cancelAtPeriodEnd = true
      await driver.deliver(driver.updated(input))
      assert.isFalse(row.cancelAtPeriodEnd)
    })
  }

  test('stripe: cancel_at counts only when no renewal comes before it', async ({ assert }) => {
    const driver = DRIVERS.stripe()
    const input = createInput()
    const cancelAt = (date: DateTime): string =>
      stripeEvent('customer.subscription.updated', input.at, {
        ...stripeSubscription(input),
        cancel_at: date.toUnixInteger(),
      })

    await driver.deliver(cancelAt(input.periodEnd))
    assert.isTrue(row.cancelAtPeriodEnd)

    await driver.deliver(cancelAt(input.periodEnd.plus({ months: 2 })))
    assert.isFalse(row.cancelAtPeriodEnd)
  })

  test('stripe: cancel_at_period_end counts without a cancel_at', async ({ assert }) => {
    const input = createInput()
    const subscription = { ...stripeSubscription(input), cancel_at_period_end: true }
    const event = stripeEvent('customer.subscription.updated', input.at, subscription)
    assert.notExists((JSON.parse(event).data.object as { cancel_at?: number }).cancel_at)

    await DRIVERS.stripe().deliver(event)
    assert.isTrue(row.cancelAtPeriodEnd)
  })

  test('paddle: a scheduled pause is not a cancellation', async ({ assert }) => {
    const driver = DRIVERS.paddle()
    const deliver = async (action: 'cancel' | 'pause' | null): Promise<boolean[]> => {
      await driver.deliver(paddleSubscriptionEvent('subscription.updated', createInput(), action))
      return [row.pauseAtPeriodEnd, row.cancelAtPeriodEnd]
    }

    assert.deepEqual(await deliver('pause'), [true, false])
    assert.deepEqual(await deliver('cancel'), [false, true])
    await deliver('pause')
    assert.deepEqual(await deliver(null), [false, false])
  })
})
