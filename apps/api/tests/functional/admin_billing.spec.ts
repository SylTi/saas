import { setTimeout } from 'node:timers/promises'
import { test } from '@japa/runner'
import request from 'supertest'
import Product from '#models/product'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import User from '#models/user'
import { truncateAllTables } from '../bootstrap.js'
import { restoreFreeTier } from './helpers/free_tier.js'
import { adminDb, createTenant } from './helpers/plugin_purchase_fixtures.js'

const BASE_URL = `http://${process.env.HOST}:${process.env.PORT}/api/v1`
const CREDENTIALS = { email: 'admin@example.com', password: 'password123' }

/** Wait until this many queries of the test database wait for a lock */
async function waitForBlockedQueries(count: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const { rows } = await adminDb().rawQuery(
      "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
    )
    if (rows.length >= count) return
    await setTimeout(25)
  }
  throw new Error(`Fewer than ${count} queries are waiting for a lock`)
}

test.group('Admin billing conflicts', (group) => {
  let cookies: string[]

  group.each.setup(async () => {
    await truncateAllTables()
    await User.create({ ...CREDENTIALS, role: 'admin', emailVerified: true, mfaEnabled: false })
    const response = await request(BASE_URL).post('/auth/login').send(CREDENTIALS).expect(200)
    cookies = response.headers['set-cookie'] as unknown as string[]
  })
  group.each.teardown(restoreFreeTier)

  test('a tier that a product uses is kept', async ({ assert }) => {
    const tier = await SubscriptionTier.findBySlugOrFail('tier1')
    await Product.create({ tierId: tier.id, provider: 'stripe', providerProductId: 'prod_1' })

    const response = await request(BASE_URL)
      .delete(`/admin/tiers/${tier.id}`)
      .set('Cookie', cookies)
      .expect(409)

    assert.deepEqual(response.body, {
      error: 'ConflictError',
      message:
        'This tier cannot be deleted, because it is used by 1 product. ' +
        'Deactivate it instead, so that nobody can choose it.',
    })
    assert.isNotNull(await SubscriptionTier.find(tier.id))
  })

  test('the free tier is deleted only after it was deactivated', async ({ assert }) => {
    const tier = await SubscriptionTier.findBySlugOrFail('free')

    const response = await request(BASE_URL)
      .delete(`/admin/tiers/${tier.id}`)
      .set('Cookie', cookies)
      .expect(409)

    assert.deepEqual(response.body, {
      error: 'ConflictError',
      message:
        'Deactivate the free tier before you delete it: tenants without a subscription use it.',
    })
    assert.isNotNull(await SubscriptionTier.find(tier.id))

    await request(BASE_URL)
      .put(`/admin/tiers/${tier.id}`)
      .set('Cookie', cookies)
      .send({ isActive: false })
      .expect(200)
    await request(BASE_URL).delete(`/admin/tiers/${tier.id}`).set('Cookie', cookies).expect(200)
    assert.isNull(await SubscriptionTier.find(tier.id))
  })

  test('a free tier with only past subscriptions is kept', async ({ assert }) => {
    const tier = await SubscriptionTier.findBySlugOrFail('free')
    const { tenant } = await createTenant()
    const subscription = await Subscription.createForTenant(tenant.id, tier.id)
    await subscription.merge({ status: 'cancelled' }).save()

    const remove = async (): Promise<string> => {
      const response = await request(BASE_URL)
        .delete(`/admin/tiers/${tier.id}`)
        .set('Cookie', cookies)
        .expect(409)
      return response.body.message
    }
    const reason =
      'This tier cannot be deleted, because it is used by 1 subscription (past ones included). '
    assert.equal(await remove(), `${reason}Deactivate it instead, so that nobody can choose it.`)
    await tier.merge({ isActive: false }).save()
    assert.equal(await remove(), `${reason}It is already inactive, so nobody can choose it.`)
    assert.isNotNull(await SubscriptionTier.find(tier.id))
  })

  test('activating and deleting the free tier at once: the second one sees the first')
    .with(['activate first', 'delete first'])
    .run(async ({ assert }, order) => {
      const tier = await SubscriptionTier.findBySlugOrFail('free')
      await tier.merge({ isActive: false }).save()
      const url = `/admin/tiers/${tier.id}`
      const send = async (call: request.Test): Promise<number> => {
        const { status } = await call.set('Cookie', cookies)
        return status
      }
      const activate = (): Promise<number> =>
        send(request(BASE_URL).put(url).send({ isActive: true }))
      const remove = (): Promise<number> => send(request(BASE_URL).delete(url))

      // Hold the row until both requests wait for it; they then get it in the order they came
      const holder = await adminDb().transaction()
      const pending: Array<Promise<number>> = []
      try {
        await holder.from('subscription_tiers').where('id', tier.id).forUpdate()
        const requests = order === 'activate first' ? [activate, remove] : [remove, activate]
        for (const start of requests) {
          pending.push(start())
          await waitForBlockedQueries(pending.length)
        }
      } finally {
        await holder.rollback()
      }

      const isKept = order === 'activate first'
      assert.deepEqual(await Promise.all(pending), isKept ? [200, 409] : [200, 404])
      assert.equal((await SubscriptionTier.find(tier.id)) !== null, isKept)
    })

  test('a provider product is linked to one tier', async ({ assert }) => {
    const tier1 = await SubscriptionTier.findBySlugOrFail('tier1')
    const tier2 = await SubscriptionTier.findBySlugOrFail('tier2')
    await Product.create({ tierId: tier1.id, provider: 'stripe', providerProductId: 'prod_1' })

    const response = await request(BASE_URL)
      .post('/admin/products')
      .set('Cookie', cookies)
      .send({ tierId: tier2.id, provider: 'stripe', providerProductId: 'prod_1' })
      .expect(409)

    assert.equal(response.body.error, 'ConflictError')
    assert.lengthOf(await Product.all(), 1)
  })
})
