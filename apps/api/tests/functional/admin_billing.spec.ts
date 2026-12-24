import { test } from '@japa/runner'
import request from 'supertest'
import Product from '#models/product'
import SubscriptionTier from '#models/subscription_tier'
import User from '#models/user'
import { truncateAllTables } from '../bootstrap.js'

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

  test('a tier that a product uses is kept', async ({ assert }) => {
    const tier = await SubscriptionTier.findBySlugOrFail('tier1')
    await Product.create({ tierId: tier.id, provider: 'stripe', providerProductId: 'prod_1' })

    const response = await request(BASE_URL)
      .delete(`/admin/tiers/${tier.id}`)
      .set('Cookie', cookies)
      .expect(409)

    assert.deepEqual(response.body, {
      error: 'ConflictError',
      message: 'This tier is still used by 1 product',
    })
    assert.isNotNull(await SubscriptionTier.find(tier.id))
  })

  test('the free tier is kept even when no row references it', async ({ assert }) => {
    const tier = await SubscriptionTier.getFreeTier()

    const response = await request(BASE_URL)
      .delete(`/admin/tiers/${tier.id}`)
      .set('Cookie', cookies)
      .expect(409)

    assert.deepEqual(response.body, {
      error: 'ConflictError',
      message: 'The free tier cannot be deleted: tenants without a subscription use it',
    })
    assert.isNotNull(await SubscriptionTier.find(tier.id))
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
