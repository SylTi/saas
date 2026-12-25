import { test } from '@japa/runner'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import AdminTiersController from '#controllers/admin_tiers_controller'
import CouponsController from '#controllers/coupons_controller'
import DiscountCodesController from '#controllers/discount_codes_controller'
import Coupon from '#models/coupon'
import DiscountCode from '#models/discount_code'
import DiscountCodeUsage from '#models/discount_code_usage'
import SubscriptionTier from '#models/subscription_tier'
import { createCouponValidator, updateCouponValidator } from '#validators/coupon'

function createContext(body: Record<string, unknown>): {
  ctx: never
  response: Record<'json' | 'created' | 'badRequest' | 'conflict', sinon.SinonStub>
} {
  const response = {
    json: sinon.stub(),
    created: sinon.stub(),
    badRequest: sinon.stub(),
    conflict: sinon.stub(),
  }
  const request = { validateUsing: sinon.stub().resolves(body) }
  return { ctx: { params: { id: 1 }, request, response } as never, response }
}

test.group('Discount code administration', (group) => {
  const controller = new DiscountCodesController()

  group.each.teardown(() => sinon.restore())

  test('creating refuses {0}')
    .with([
      ['more than 100 percent', { discountType: 'percent', discountValue: 101 }],
      ['a fixed discount without currency', { discountType: 'fixed', discountValue: 500 }],
    ] as Array<[string, Record<string, unknown>]>)
    .run(async ({ assert }, [, values]) => {
      const transaction = sinon.stub(db, 'transaction')
      const { ctx, response } = createContext({ code: 'SAVE', ...values })

      await controller.store(ctx)

      assert.isTrue(response.badRequest.calledOnce)
      assert.isTrue(transaction.notCalled)
    })

  test('updating checks the resulting discount: {0}')
    .with([
      ['fixed 500 becomes 500 percent', { discountType: 'percent' }, false],
      ['fixed loses its currency', { currency: null }, false],
      ['fixed becomes 50 percent', { discountType: 'percent', discountValue: 50 }, true],
      ['only deactivated', { isActive: false }, true],
    ] as Array<[string, Record<string, unknown>, boolean]>)
    .run(async ({ assert }, [, values, saved]) => {
      const code = Object.assign(new DiscountCode(), {
        id: 1,
        code: 'SAVE',
        discountType: 'fixed',
        // PostgreSQL returns numeric columns as strings
        discountValue: '500.00',
        currency: 'usd',
        createdAt: { toISO: () => '2026-01-01T00:00:00.000Z' },
      })
      sinon.stub(DiscountCode, 'findOrFail').resolves(code)
      const save = sinon.stub(code, 'save').resolvesThis()
      const { ctx, response } = createContext(values)

      await controller.update(ctx)

      assert.equal(save.called, saved)
      assert.equal(response.badRequest.called, !saved)
    })
})

test.group('Tier administration', (group) => {
  group.each.teardown(() => sinon.restore())

  test('slugs are compared and stored in lower case', async ({ assert }) => {
    const find = sinon.stub(SubscriptionTier, 'findBySlug').resolves(null)
    const create = sinon.stub(SubscriptionTier, 'create').resolves(new SubscriptionTier())
    const { ctx } = createContext({ slug: 'Pro', name: 'Pro' })

    await new AdminTiersController().store(ctx)

    assert.isTrue(find.calledOnceWith('pro'))
    assert.containSubset(create.firstCall.args[0], { slug: 'pro' })
  })
})

test.group('Coupon codes', () => {
  test('codes that are easy to guess are refused', async ({ assert }) => {
    const create = (code: string): Promise<unknown> =>
      createCouponValidator.validate({ code, creditAmount: 500 })

    await assert.rejects(() => create('AB12'))
    assert.containSubset(await create('GIFT50'), { code: 'GIFT50' })
  })

  test('an update cannot introduce a code that is easy to guess', async ({ assert }) => {
    await assert.rejects(() => updateCouponValidator.validate({ code: 'AB12' }))
    assert.containSubset(await updateCouponValidator.validate({ code: 'GIFT50' }), {
      code: 'GIFT50',
    })
    assert.deepEqual(await updateCouponValidator.validate({ isActive: false }), { isActive: false })
  })
})

const CREATED = '2026-01-01T00:00:00.000Z'
const date = (iso: string): DateTime => DateTime.fromISO(iso, { zone: 'utc' })

/** Answer every query of a model with these rows, inside or outside a transaction */
function stubQueries(model: { query: unknown }, rows: unknown[]): void {
  const query = {
    where: () => query,
    preload: () => query,
    orderBy: () => query,
    first: async () => null,
    firstOrFail: async () => rows[0],
    then: (resolve: (value: unknown[]) => unknown) => resolve(rows),
  }
  sinon.stub(model as { query: () => unknown }, 'query').returns(query)
}

function stubTransaction(): void {
  sinon
    .stub(db, 'transaction')
    .callsFake((async (callback: (trx: unknown) => Promise<unknown>) =>
      callback({ rawQuery: sinon.stub().resolves() })) as typeof db.transaction)
}

test.group('Coupon responses', (group) => {
  const controller = new CouponsController()
  const stored = {
    id: 1,
    code: 'GIFT50',
    description: 'A gift',
    creditAmount: 500,
    currency: 'usd',
    isActive: true,
    redeemedByUserId: null,
    redeemedForTenantId: null,
  }
  const dates = { expiresAt: null, redeemedAt: null, createdAt: CREATED, updatedAt: null }

  group.each.teardown(() => sinon.restore())

  function createCoupon(values: Record<string, unknown> = {}): Coupon {
    return Object.assign(new Coupon(), {
      ...stored,
      expiresAt: null,
      redeemedAt: null,
      createdAt: date(CREATED),
      updatedAt: null,
      ...values,
    })
  }

  test('list and detail name who redeemed a coupon', async ({ assert }) => {
    const redemption = { redeemedByUserId: 5, redeemedForTenantId: 7, isActive: false }
    const coupon = createCoupon({
      ...redemption,
      expiresAt: date('2026-03-01T00:00:00.000Z'),
      redeemedAt: date('2026-02-01T00:00:00.000Z'),
      updatedAt: date('2026-02-02T00:00:00.000Z'),
    })
    // Relations are set as Lucid sets them when they are preloaded
    coupon.$setRelated('redeemedByUser', { email: 'owner@example.test' } as never)
    coupon.$setRelated('redeemedForTenant', { name: 'Acme' } as never)
    stubQueries(Coupon, [coupon])
    const list = createContext({})
    const detail = createContext({})

    await controller.index(list.ctx)
    await controller.show(detail.ctx)

    const expected = {
      ...stored,
      ...redemption,
      redeemedByUserEmail: 'owner@example.test',
      redeemedForTenantName: 'Acme',
      expiresAt: '2026-03-01T00:00:00.000Z',
      redeemedAt: '2026-02-01T00:00:00.000Z',
      createdAt: CREATED,
      updatedAt: '2026-02-02T00:00:00.000Z',
    }
    assert.deepEqual(list.response.json.args, [[{ data: [expected] }]])
    assert.deepEqual(detail.response.json.args, [[{ data: expected }]])
  })

  test('list shows an unused coupon without redemption', async ({ assert }) => {
    stubQueries(Coupon, [createCoupon()])
    const { ctx, response } = createContext({})

    await controller.index(ctx)

    const nobody = { redeemedByUserEmail: null, redeemedForTenantName: null }
    assert.deepEqual(response.json.args, [[{ data: [{ ...stored, ...dates, ...nobody }] }]])
  })

  test('create and update return the coupon', async ({ assert }) => {
    const coupon = createCoupon()
    stubTransaction()
    stubQueries(Coupon, [])
    sinon.stub(Coupon, 'create').resolves(coupon)
    sinon.stub(Coupon, 'findOrFail').resolves(coupon)
    sinon.stub(coupon, 'save').resolvesThis()
    const created = createContext({ code: 'gift50', creditAmount: 500 })
    const updated = createContext({ creditAmount: 700 })

    await controller.store(created.ctx)
    await controller.update(updated.ctx)

    assert.deepEqual(created.response.created.args, [
      [{ data: { ...stored, ...dates }, message: 'Coupon created successfully' }],
    ])
    assert.deepEqual(updated.response.json.args, [
      [
        {
          data: { ...stored, ...dates, creditAmount: 700 },
          message: 'Coupon updated successfully',
        },
      ],
    ])
  })
})

test.group('Discount code responses', (group) => {
  const controller = new DiscountCodesController()
  const stored = {
    id: 1,
    code: 'SAVE',
    description: null,
    discountType: 'percent' as const,
    discountValue: 20,
    currency: null,
    minAmount: 100,
    maxUses: 10,
    maxUsesPerTenant: 1,
    timesUsed: 2,
    isActive: true,
  }
  const expected = {
    ...stored,
    expiresAt: '2026-03-01T00:00:00.000Z',
    createdAt: CREATED,
    updatedAt: null,
  }

  group.each.teardown(() => sinon.restore())

  function createDiscountCode(): DiscountCode {
    return Object.assign(new DiscountCode(), {
      ...stored,
      expiresAt: date(expected.expiresAt),
      createdAt: date(CREATED),
      updatedAt: null,
    })
  }

  test('list returns the codes and detail adds their usages', async ({ assert }) => {
    const code = createDiscountCode()
    stubQueries(DiscountCode, [code])
    sinon.stub(DiscountCode, 'findOrFail').resolves(code)
    const usage = { id: 9, tenantId: 7, userId: 5, usedAt: date(CREATED), checkoutSessionId: 'cs' }
    const names = { tenant: { name: 'Acme' }, user: { email: 'owner@example.test' } }
    stubQueries(DiscountCodeUsage, [
      { ...usage, ...names },
      { ...usage, id: 10, userId: null },
    ])
    const list = createContext({})
    const detail = createContext({})

    await controller.index(list.ctx)
    await controller.show(detail.ctx)

    const shown = { ...usage, usedAt: CREATED }
    assert.deepEqual(list.response.json.args, [[{ data: [expected] }]])
    assert.deepEqual(detail.response.json.args, [
      [
        {
          data: {
            ...expected,
            usages: [
              { ...shown, tenantName: 'Acme', userEmail: 'owner@example.test' },
              { ...shown, id: 10, userId: null, tenantName: null, userEmail: null },
            ],
          },
        },
      ],
    ])
  })

  test('create and update return the code', async ({ assert }) => {
    const code = createDiscountCode()
    stubTransaction()
    stubQueries(DiscountCode, [])
    sinon.stub(DiscountCode, 'create').resolves(code)
    sinon.stub(DiscountCode, 'findOrFail').resolves(code)
    sinon.stub(code, 'save').resolvesThis()
    const values = { code: 'SAVE', discountType: 'percent', discountValue: 20 }
    const created = createContext(values)
    const updated = createContext({ maxUses: 11 })

    await controller.store(created.ctx)
    await controller.update(updated.ctx)

    assert.deepEqual(created.response.created.args, [
      [{ data: expected, message: 'Discount code created successfully' }],
    ])
    assert.deepEqual(updated.response.json.args, [
      [{ data: { ...expected, maxUses: 11 }, message: 'Discount code updated successfully' }],
    ])
  })
})
