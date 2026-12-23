import { test } from '@japa/runner'
import sinon from 'sinon'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import Coupon from '#models/coupon'
import Tenant from '#models/tenant'
import CouponService from '#services/coupon_service'
import { CurrencyMismatchError } from '#exceptions/billing_errors'

function queryStub(result: unknown): never {
  return {
    where: sinon.stub().returnsThis(),
    forUpdate: sinon.stub().returnsThis(),
    first: sinon.stub().resolves(result),
    firstOrFail: sinon.stub().resolves(result),
  } as never
}

function createTenant(balance: number, balanceCurrency: string): Tenant {
  return Object.assign(new Tenant(), { id: 7, balance, balanceCurrency })
}

test.group('Tenant credit', (group) => {
  const trx = {} as TransactionClientContract

  group.each.setup(() => {
    sinon.stub(Tenant.prototype, 'save').resolvesThis()
    sinon.stub(Tenant.prototype, 'useTransaction').returnsThis()
    sinon.stub(Coupon.prototype, 'save').resolvesThis()
    sinon.stub(Coupon.prototype, 'useTransaction').returnsThis()
  })
  group.each.teardown(() => sinon.restore())

  function createCoupon(values: Partial<Coupon> = {}): Coupon {
    return Object.assign(new Coupon(), {
      id: 1,
      creditAmount: '500.00',
      currency: 'eur',
      isActive: true,
      redeemedForTenantId: null,
      ...values,
    })
  }

  test('adds credit in the currency of the balance', async ({ assert }) => {
    const tenant = createTenant(100, 'EUR')
    assert.equal(await tenant.addCredit(500, 'eur'), 600)
    assert.equal(tenant.balanceCurrency, 'eur')
  })

  test('an empty balance takes on the currency of the credit', async ({ assert }) => {
    const tenant = createTenant(0, 'usd')
    await tenant.addCredit(500, 'eur')
    assert.deepEqual(tenant.getBalance(), { balance: 500, currency: 'eur' })
  })

  test('a coupon in another currency is refused and stays usable', async ({ assert }) => {
    const tenant = createTenant(100, 'usd')
    const coupon = createCoupon()
    sinon.stub(Tenant, 'query').returns(queryStub(tenant))
    sinon.stub(Coupon, 'query').returns(queryStub(coupon))

    const error = await new CouponService()
      .redeemCouponForTenant('GIFT-500', 7, 5, trx)
      .catch((reason: unknown) => reason)

    assert.instanceOf(error, CurrencyMismatchError)
    assert.equal(tenant.balance, 100)
    assert.isTrue(coupon.isRedeemable())
  })

  test('a redeemed coupon is worth its amount once', async ({ assert }) => {
    const tenant = createTenant(0, 'usd')
    const coupon = createCoupon()
    sinon.stub(Tenant, 'query').returns(queryStub(tenant))
    sinon.stub(Coupon, 'query').returns(queryStub(coupon))
    const service = new CouponService()

    const first = await service.redeemCouponForTenant('GIFT-500', 7, 5, trx)
    const second = await service.redeemCouponForTenant('GIFT-500', 7, 5, trx)

    assert.isTrue(first.success)
    assert.equal(first.newBalance, 500)
    assert.isFalse(second.success)
    assert.equal(tenant.balance, 500)
  })

  test('unusable codes cannot be told apart', async ({ assert }) => {
    const query = sinon.stub(Coupon, 'query')
    const messages = new Set<string | undefined>()
    for (const coupon of [
      null,
      createCoupon({ isActive: false }),
      createCoupon({ isActive: false, redeemedForTenantId: 9 }),
    ]) {
      query.returns(queryStub(coupon))
      const result = await new CouponService().redeemCouponForTenant('GUESS1', 7, 5, trx)
      assert.isFalse(result.success)
      messages.add(result.message)
    }
    assert.equal(messages.size, 1)
  })
})
