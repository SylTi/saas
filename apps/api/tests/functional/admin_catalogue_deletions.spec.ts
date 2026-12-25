import { test } from '@japa/runner'
import request from 'supertest'
import Coupon from '#models/coupon'
import DiscountCode from '#models/discount_code'
import Price from '#models/price'
import Product from '#models/product'
import SubscriptionTier from '#models/subscription_tier'
import { truncateAllTables } from '../bootstrap.js'
import { adminCookies, expectAdminOnly } from './helpers/admin_access.js'
import {
  adminDb,
  BASE_URL,
  createTenant,
  createUser,
  loginAndGetCookie,
} from './helpers/plugin_purchase_fixtures.js'

async function createProduct(tierSlug: string): Promise<Product> {
  const tier = await SubscriptionTier.findBySlugOrFail(tierSlug)
  return Product.create({
    tierId: tier.id,
    provider: 'stripe',
    providerProductId: `prod_${tierSlug}`,
  })
}

async function createPrice(product: Product, interval: 'month' | 'year'): Promise<Price> {
  return Price.create({
    productId: product.id,
    provider: 'stripe',
    providerPriceId: `price_${product.id}_${interval}`,
    interval,
    currency: 'usd',
    unitAmount: 999,
    taxBehavior: 'exclusive',
    isActive: true,
  })
}

async function createDiscountCode(code: string): Promise<DiscountCode> {
  return DiscountCode.create({ code, discountType: 'percent', discountValue: 10, isActive: true })
}

async function createCoupon(code: string): Promise<Coupon> {
  return Coupon.create({ code, creditAmount: 500, currency: 'usd', isActive: true })
}

async function idsIn(table: string): Promise<number[]> {
  const rows = await adminDb().from(table).orderBy('id').select('id')
  return rows.map(({ id }) => id)
}

function remove(resource: string, id: number): request.Test {
  return request(BASE_URL)
    .delete(`/api/v1/admin/${resource}/${id}`)
    .set('Accept', 'application/json')
}

test.group('Admin - catalogue deletions', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  test('a product is deleted with its prices, and nothing else', async ({ assert }) => {
    const product = await createProduct('tier1')
    await createPrice(product, 'month')
    await createPrice(product, 'year')
    const otherProduct = await createProduct('tier2')
    const otherPrice = await createPrice(otherProduct, 'month')

    const response = await remove('products', product.id)
      .set('Cookie', await adminCookies())
      .expect(200)

    assert.deepEqual(response.body, {
      message: 'Product and associated prices deleted successfully',
    })
    assert.deepEqual(await idsIn('products'), [otherProduct.id])
    assert.deepEqual(await idsIn('prices'), [otherPrice.id])
    assert.isNotNull(await SubscriptionTier.find(product.tierId))
  })

  test('a price is deleted without its product or the other prices', async ({ assert }) => {
    const product = await createProduct('tier1')
    const monthly = await createPrice(product, 'month')
    const yearly = await createPrice(product, 'year')

    const response = await remove('prices', monthly.id)
      .set('Cookie', await adminCookies())
      .expect(200)

    assert.deepEqual(response.body, { message: 'Price deleted successfully' })
    assert.deepEqual(await idsIn('prices'), [yearly.id])
    assert.deepEqual(await idsIn('products'), [product.id])
  })

  test('a discount code is deleted with its own usages', async ({ assert }) => {
    const { tenant, owner } = await createTenant()
    const code = await createDiscountCode('SAVE10')
    const otherCode = await createDiscountCode('SAVE20')
    for (const { id } of [code, otherCode]) {
      await adminDb().table('discount_code_usages').insert({
        discount_code_id: id,
        user_id: owner.id,
        tenant_id: tenant.id,
        used_at: new Date(),
      })
    }

    const response = await remove('discount-codes', code.id)
      .set('Cookie', await adminCookies())
      .expect(200)

    assert.deepEqual(response.body, { message: 'Discount code deleted successfully' })
    assert.deepEqual(await idsIn('discount_codes'), [otherCode.id])
    const usages = await adminDb().from('discount_code_usages').select('discount_code_id')
    assert.deepEqual(usages, [{ discount_code_id: otherCode.id }])
  })

  test('a deleted coupon can no longer be redeemed', async ({ assert }) => {
    const { tenant, owner } = await createTenant()
    const coupon = await createCoupon('GIFT')
    const otherCoupon = await createCoupon('OTHER')

    const response = await remove('coupons', coupon.id)
      .set('Cookie', await adminCookies())
      .expect(200)

    assert.deepEqual(response.body, { message: 'Coupon deleted successfully' })
    assert.deepEqual(await idsIn('coupons'), [otherCoupon.id])
    const refused = await request(BASE_URL)
      .post('/api/v1/billing/redeem-coupon')
      .set('Cookie', await loginAndGetCookie(owner.email))
      .set('X-Tenant-ID', String(tenant.id))
      .send({ code: 'GIFT', tenantId: tenant.id })
    assert.isAtLeast(refused.status, 400)
    assert.isBelow(refused.status, 500)
    const row = await adminDb().from('tenants').where('id', tenant.id).firstOrFail()
    assert.equal(Number(row.balance), 0)
  })

  test('deleting a redeemed coupon keeps the credit of the tenant', async ({ assert }) => {
    const { tenant, owner } = await createTenant()
    const coupon = await createCoupon('GIFT')
    await request(BASE_URL)
      .post('/api/v1/billing/redeem-coupon')
      .set('Cookie', await loginAndGetCookie(owner.email))
      .set('X-Tenant-ID', String(tenant.id))
      .send({ code: 'GIFT', tenantId: tenant.id })
      .expect(200)

    await remove('coupons', coupon.id)
      .set('Cookie', await adminCookies())
      .expect(200)

    assert.deepEqual(await idsIn('coupons'), [])
    const row = await adminDb().from('tenants').where('id', tenant.id).firstOrFail()
    assert.equal(Number(row.balance), 500)
  })

  const resources: Array<[string, string, () => Promise<{ id: number }>]> = [
    ['products', 'products', () => createProduct('tier1')],
    ['prices', 'prices', async () => createPrice(await createProduct('tier1'), 'month')],
    ['discount-codes', 'discount_codes', () => createDiscountCode('SAVE10')],
    ['coupons', 'coupons', () => createCoupon('GIFT')],
  ]

  for (const [resource, table, create] of resources) {
    test(`DELETE /admin/${resource}/:id is closed to everyone but platform admins`, async ({
      assert,
    }) => {
      const { id } = await create()
      const { owner } = await createTenant()

      await expectAdminOnly(() => remove(resource, id), [owner, await createUser()])

      assert.deepEqual(await idsIn(table), [id])
    })

    test(`DELETE /admin/${resource}/:id answers 404 for an unknown id`, async ({ assert }) => {
      const { id } = await create()

      await remove(resource, id + 1)
        .set('Cookie', await adminCookies())
        .expect(404)

      assert.deepEqual(await idsIn(table), [id])
    })
  }
})
