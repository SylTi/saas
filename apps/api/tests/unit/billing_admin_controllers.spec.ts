import { test } from '@japa/runner'
import sinon from 'sinon'
import db from '@adonisjs/lucid/services/db'
import AdminTiersController from '#controllers/admin_tiers_controller'
import DiscountCodesController from '#controllers/discount_codes_controller'
import DiscountCode from '#models/discount_code'
import SubscriptionTier from '#models/subscription_tier'
import { createCouponValidator } from '#validators/coupon'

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
})
