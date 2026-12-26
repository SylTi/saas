import { test } from '@japa/runner'
import request from 'supertest'
import { DateTime } from 'luxon'
import Price from '#models/price'
import Product from '#models/product'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import User from '#models/user'
import { truncateAllTables } from '../bootstrap.js'
import { adminCookies } from './helpers/admin_access.js'
import { waitForBlockedQueries } from './helpers/database_locks.js'
import { restoreFreeTier } from './helpers/free_tier.js'
import { adminDb, createTenant, uniqueId } from './helpers/plugin_purchase_fixtures.js'

const BASE_URL = `http://${process.env.HOST}:${process.env.PORT}/api/v1`
const CREDENTIALS = { email: 'admin@example.com', password: 'password123' }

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

  test('a tier already priced at level 0 can be withdrawn and renamed, not repriced', async ({
    assert,
  }) => {
    // The API refuses to create such a tier
    const tier = await SubscriptionTier.create({
      slug: `priced-${uniqueId()}`.slice(0, 20),
      name: 'Priced',
      level: 0,
      priceMonthly: 999,
      isActive: true,
    })
    const update = (body: object): request.Test =>
      request(BASE_URL).put(`/admin/tiers/${tier.id}`).set('Cookie', cookies).send(body)

    try {
      await update({ isActive: false }).expect(200)
      // The form of the admin page always sends the level and the price
      await update({ name: 'Withdrawn', level: 0, priceMonthly: 999 }).expect(200)
      await update({ priceMonthly: 1999 }).expect(400)

      await tier.refresh()
      assert.isFalse(tier.isActive)
      assert.equal(tier.name, 'Withdrawn')
      assert.equal(Number(tier.priceMonthly), 999)
    } finally {
      await tier.delete()
    }
  })

  test('a price must have the provider of its product', async ({ assert }) => {
    const tier = await SubscriptionTier.findBySlugOrFail('tier1')
    const product = await Product.create({
      tierId: tier.id,
      provider: 'stripe',
      providerProductId: 'prod_1',
    })
    const create = (provider: string): request.Test =>
      request(BASE_URL).post('/admin/prices').set('Cookie', cookies).send({
        productId: product.id,
        provider,
        providerPriceId: 'price_1',
        interval: 'month',
        currency: 'usd',
        unitAmount: 999,
      })

    await create('paddle').expect(400, {
      error: 'ProviderMismatch',
      message: 'Price provider must match the product provider',
    })
    await create('strpe').expect(422)
    assert.lengthOf(await Price.all(), 0)
    await create('stripe').expect(201)
  })
})

test.group('Admin lists - tier of a tenant', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  /** A workspace whose tier1 subscription reached its end date one hour ago */
  async function createOverdue(providerSubscriptionId: string | null): Promise<number> {
    const { tenant, owner } = await createTenant()
    await owner.merge({ currentTenantId: tenant.id }).save()
    await adminDb().from('subscriptions').where('tenant_id', tenant.id).delete()
    const tier = await SubscriptionTier.findBySlugOrFail('tier1')
    const subscription = await Subscription.createForTenant(
      tenant.id,
      tier.id,
      DateTime.now().minus({ hours: 1 })
    )
    if (providerSubscriptionId) {
      await subscription.merge({ providerName: 'stripe', providerSubscriptionId }).save()
    }
    return tenant.id
  }

  test('a renewal in progress keeps its tier, an ended trial does not', async ({ assert }) => {
    const renewing = await createOverdue(`sub_${uniqueId()}`)
    const ended = await createOverdue(null)
    const cookies = await adminCookies()
    const list = async (path: string): Promise<Array<Record<string, unknown>>> => {
      const response = await request(BASE_URL).get(path).set('Cookie', cookies).expect(200)
      return response.body.data
    }

    for (const [path, key] of [
      ['/admin/tenants', 'id'],
      ['/admin/users', 'currentTenantId'],
    ]) {
      const rows = await list(path)
      const find = (tenantId: number): Record<string, unknown> | undefined =>
        rows.find((row) => row[key] === tenantId)
      assert.equal(find(renewing)?.subscriptionTier, 'tier1', path)
      assert.isNotNull(find(renewing)?.subscriptionExpiresAt, path)
      assert.equal(find(ended)?.subscriptionTier, 'free', path)
      assert.isNull(find(ended)?.subscriptionExpiresAt, path)
    }
  })
})

test.group('Admin prices - free trial', (group) => {
  let cookies: string[]

  group.each.setup(async () => {
    await truncateAllTables()
    await User.create({ ...CREDENTIALS, role: 'admin', emailVerified: true, mfaEnabled: false })
    const response = await request(BASE_URL).post('/auth/login').send(CREDENTIALS).expect(200)
    cookies = response.headers['set-cookie'] as unknown as string[]
  })

  async function trialDaysOf(id: number): Promise<number | null> {
    const price = await Price.findOrFail(id)
    return price.trialDays
  }

  async function createProduct(provider: string): Promise<Product> {
    const tier = await SubscriptionTier.findBySlugOrFail('tier1')
    return Product.create({ tierId: tier.id, provider, providerProductId: `prod_${uniqueId()}` })
  }

  function createPrice(product: Product, values: object): request.Test {
    return request(BASE_URL)
      .post('/admin/prices')
      .set('Cookie', cookies)
      .send({
        productId: product.id,
        provider: product.provider,
        providerPriceId: `price_${uniqueId()}`,
        interval: 'month',
        currency: 'usd',
        unitAmount: 999,
        ...values,
      })
  }

  function updatePrice(id: number, values: object): request.Test {
    return request(BASE_URL).put(`/admin/prices/${id}`).set('Cookie', cookies).send(values)
  }

  test('a price has no trial unless one is set', async ({ assert }) => {
    const product = await createProduct('stripe')

    const response = await createPrice(product, {}).expect(201)

    assert.isNull(response.body.data.trialDays)
  })

  test('the trial of a price is set, changed, removed and listed', async ({ assert }) => {
    const product = await createProduct('stripe')

    const created = await createPrice(product, { trialDays: 14 }).expect(201)
    const { id } = created.body.data
    assert.equal(created.body.data.trialDays, 14)

    const changed = await updatePrice(id, { trialDays: 7 }).expect(200)
    assert.equal(changed.body.data.trialDays, 7)
    const list = await request(BASE_URL).get('/admin/prices').set('Cookie', cookies).expect(200)
    assert.equal(list.body.data[0].trialDays, 7)

    // Leaving it out keeps it
    const kept = await updatePrice(id, { unitAmount: 1999 }).expect(200)
    assert.equal(kept.body.data.trialDays, 7)

    const removed = await updatePrice(id, { trialDays: null }).expect(200)
    assert.isNull(removed.body.data.trialDays)
  })

  test('a trial of {0} days is refused')
    .with([[0], [-3], [1.5], [366], ['two weeks']] as Array<[unknown]>)
    .run(async ({ assert }, [trialDays]) => {
      const product = await createProduct('stripe')
      const price = await createPrice(product, {}).expect(201)

      await createPrice(product, { trialDays }).expect(422)
      await updatePrice(price.body.data.id, { trialDays }).expect(422)
      assert.isNull(await trialDaysOf(price.body.data.id))
    })

  test('the longest trial is a year', async () => {
    const product = await createProduct('polar')

    await createPrice(product, { trialDays: 365 }).expect(201)
  })

  test('a {0} price cannot have a trial: the provider configures it')
    .with(['paddle', 'lemonsqueezy'])
    .run(async ({ assert }, provider) => {
      const product = await createProduct(provider)
      const refusal = {
        error: 'TrialNotSupported',
        message: `The ${provider} checkout cannot start a free trial. Configure the trial on the price in ${provider} instead, and leave the trial length empty here.`,
      }

      await createPrice(product, { trialDays: 14 }).expect(400, refusal)
      assert.lengthOf(await Price.all(), 0)

      const price = await createPrice(product, { trialDays: null }).expect(201)
      await updatePrice(price.body.data.id, { trialDays: 14 }).expect(400, refusal)
      assert.isNull(await trialDaysOf(price.body.data.id))
    })

  test('the billing tiers show the trial of each price', async ({ assert }) => {
    const product = await createProduct('stripe')
    await createPrice(product, { trialDays: 14 }).expect(201)

    const response = await request(BASE_URL).get('/billing/tiers').expect(200)

    const tier1 = response.body.data.find(
      (row: { tier: { slug: string } }) => row.tier.slug === 'tier1'
    )
    assert.equal(tier1.prices[0].trialDays, 14)
  })
})
