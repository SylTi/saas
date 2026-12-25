import { test } from '@japa/runner'
import sinon from 'sinon'
import app from '@adonisjs/core/services/app'
import Stripe from 'stripe'
import { Paddle } from '@paddle/paddle-node-sdk'
import { Polar } from '@polar-sh/sdk'
import { lemonSqueezySetup } from '@lemonsqueezy/lemonsqueezy.js'
import PaymentCustomer from '#models/payment_customer'
import Price from '#models/price'
import StripeProvider from '#services/providers/stripe_provider'
import PaddleProvider from '#services/providers/paddle_provider'
import LemonSqueezyProvider from '#services/providers/lemonsqueezy_provider'
import PolarProvider from '#services/providers/polar_provider'
import type { CheckoutDiscount, CheckoutSessionParams } from '#services/types/payment_provider'

const PERCENT: CheckoutDiscount = { code: 'SAVE', type: 'percent', value: 20, currency: 'usd' }
const FIXED: CheckoutDiscount = { code: 'SAVE', type: 'fixed', value: 500, currency: 'usd' }
const METADATA = { discount_code_id: '11', discount_used_by: '5' }

function checkoutWith(discount?: CheckoutDiscount): CheckoutSessionParams {
  return {
    tenant: { tenantId: 1, email: 'owner@example.test' },
    priceId: 1,
    successUrl: 'https://app.example.test/success',
    cancelUrl: 'https://app.example.test/cancel',
    ...(discount && { discount, metadata: METADATA }),
  }
}

test.group('Checkout discounts at the payment providers', (group) => {
  const originalFetch = globalThis.fetch

  group.each.setup(() => {
    // The providers skip their API in tests; these tests need the calls, on stubbed clients
    Object.defineProperty(app, 'inTest', { value: false, configurable: true })
    const price = {
      providerPriceId: '101',
      product: { tierId: 2, providerProductId: 'prod_1' },
    }
    sinon.stub(Price, 'query').returns({
      where: sinon.stub().returnsThis(),
      preload: sinon.stub().returnsThis(),
      firstOrFail: sinon.stub().resolves(price),
    } as unknown as ReturnType<typeof Price.query>)
    sinon.stub(PaymentCustomer, 'findByTenant').resolves(null)
  })

  group.each.teardown(() => {
    sinon.restore()
    globalThis.fetch = originalFetch
    Reflect.deleteProperty(app, 'inTest')
  })

  test('Stripe gets a single-use coupon', async ({ assert }) => {
    const stripe = new Stripe('sk_test_key')
    const coupon = sinon.stub(stripe.coupons, 'create').resolves({ id: 'co_1' } as never)
    const session = sinon
      .stub(stripe.checkout.sessions, 'create')
      .resolves({ id: 'cs_1', url: 'https://pay.example.test' } as never)
    const provider: StripeProvider = Object.assign(Object.create(StripeProvider.prototype), {
      name: 'stripe',
      stripe,
    })

    await provider.createCheckoutSession(checkoutWith(PERCENT))
    await provider.createCheckoutSession(checkoutWith(FIXED))
    await provider.createCheckoutSession(checkoutWith())

    const once = { name: 'SAVE', duration: 'once', max_redemptions: 1 }
    assert.deepEqual(
      coupon.args.map(([params]) => params as unknown),
      [
        { ...once, percent_off: 20 },
        { ...once, amount_off: 500, currency: 'usd' },
      ]
    )
    const sessions = session.args.map(([params]) => params as Stripe.Checkout.SessionCreateParams)
    assert.deepEqual(sessions[0].discounts, [{ coupon: 'co_1' }])
    assert.containSubset(sessions[0].metadata, METADATA)
    assert.isUndefined(sessions[2].discounts)
  })

  test('Paddle gets a discount on the transaction', async ({ assert }) => {
    const paddle = new Paddle('pdl_test_key')
    const create = sinon
      .stub(paddle.transactions, 'create')
      .resolves({ id: 'txn_1', checkout: { url: 'https://pay.example.test' } } as never)
    const provider: PaddleProvider = Object.assign(Object.create(PaddleProvider.prototype), {
      name: 'paddle',
      paddle,
    })

    await provider.createCheckoutSession(checkoutWith(PERCENT))
    await provider.createCheckoutSession(checkoutWith(FIXED))
    await provider.createCheckoutSession(checkoutWith())

    const [percent, fixed, none] = create.args.map(
      ([request]) => request as unknown as Record<string, unknown>
    )
    const firstPaymentOnly = { description: 'SAVE', recur: false, restrictTo: ['101'] }
    assert.deepEqual(percent.discount, {
      type: 'percentage',
      amount: '20',
      ...firstPaymentOnly,
    })
    assert.containSubset(percent.customData, METADATA)
    assert.deepEqual(fixed.discount, { type: 'flat', amount: '500', ...firstPaymentOnly })
    assert.equal(fixed.currencyCode, 'USD')
    assert.notProperty(none, 'discount')
  })

  test('Polar gets a single-use discount', async ({ assert }) => {
    const polar = new Polar({ accessToken: 'polar_test' })
    const discount = sinon.stub(polar.discounts, 'create').resolves({ id: 'disc_1' } as never)
    const checkout = sinon
      .stub(polar.checkouts, 'create')
      .resolves({ id: 'co_1', url: 'https://pay.example.test' } as never)
    const provider: PolarProvider = Object.assign(Object.create(PolarProvider.prototype), {
      name: 'polar',
      polar,
    })

    await provider.createCheckoutSession(checkoutWith({ ...PERCENT, value: 12.5 }))
    await provider.createCheckoutSession(checkoutWith(FIXED))

    assert.containSubset(discount.firstCall.args[0], {
      type: 'percentage',
      basisPoints: 1250,
      duration: 'once',
      maxRedemptions: 1,
      products: ['prod_1'],
    })
    assert.containSubset(discount.secondCall.args[0], { type: 'fixed', amount: 500 })
    assert.equal(checkout.firstCall.args[0].discountId, 'disc_1')
    assert.containSubset(checkout.firstCall.args[0].metadata, METADATA)
  })

  test('Polar refuses a fixed discount in another currency than USD', async ({ assert }) => {
    const polar = new Polar({ accessToken: 'polar_test' })
    const checkout = sinon.stub(polar.checkouts, 'create')
    const provider: PolarProvider = Object.assign(Object.create(PolarProvider.prototype), {
      name: 'polar',
      polar,
    })

    const error = await provider
      .createCheckoutSession(checkoutWith({ ...FIXED, currency: 'eur' }))
      .catch((reason: unknown) => reason)

    assert.containSubset(error, { type: 'DiscountNotSupported', status: 400 })
    assert.isTrue(checkout.notCalled)
  })

  function createLemonSqueezy(): {
    provider: LemonSqueezyProvider
    requests: Array<{ path: string; attributes: Record<string, unknown> }>
  } {
    lemonSqueezySetup({ apiKey: 'ls_test_key' })
    const requests: Array<{ path: string; attributes: Record<string, unknown> }> = []
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      const { data } = JSON.parse(init.body as string)
      requests.push({ path: new URL(url).pathname, attributes: data.attributes })
      const attributes = { url: 'https://pay.example.test' }
      return Response.json({ data: { id: '1', attributes } }, { status: 201 })
    }) as typeof fetch
    const provider: LemonSqueezyProvider = Object.assign(
      Object.create(LemonSqueezyProvider.prototype),
      { name: 'lemonsqueezy', storeId: '1' }
    )
    return { provider, requests }
  }

  test('LemonSqueezy gets a random single-use code', async ({ assert }) => {
    const { provider, requests } = createLemonSqueezy()

    await provider.createCheckoutSession(checkoutWith(PERCENT))

    const [discount, checkout] = requests
    assert.equal(discount.path, '/v1/discounts')
    assert.containSubset(discount.attributes, {
      name: 'SAVE',
      amount: 20,
      amount_type: 'percent',
      duration: 'once',
      is_limited_redemptions: true,
      max_redemptions: 1,
    })
    assert.match(discount.attributes.code as string, /^[A-Z0-9]{24}$/)
    const checkoutData = checkout.attributes.checkout_data as Record<string, unknown>
    assert.equal(checkoutData.discount_code, discount.attributes.code)
    assert.containSubset(checkoutData.custom, METADATA)
    assert.equal(checkout.attributes.expires_at, discount.attributes.expires_at)
  })

  test('LemonSqueezy refuses a fraction of a percent', async ({ assert }) => {
    const { provider, requests } = createLemonSqueezy()

    const error = await provider
      .createCheckoutSession(checkoutWith({ ...PERCENT, value: 12.5 }))
      .catch((reason: unknown) => reason)

    assert.containSubset(error, { type: 'DiscountNotSupported', status: 400 })
    assert.isEmpty(requests)
  })
})
