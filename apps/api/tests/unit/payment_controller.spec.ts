import { test } from '@japa/runner'
import type { BillingTierDTO } from '@saas/shared'
import sinon from 'sinon'
import PaymentController, { isValidReturnUrl } from '#controllers/payment_controller'
import PaymentCustomer from '#models/payment_customer'
import Product from '#models/product'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import env from '#start/env'
import logger from '@adonisjs/core/services/logger'
import { DateTime } from 'luxon'
import PaymentService from '#services/payment_service'
import { BillingRequestError } from '#exceptions/billing_request_error'

test.group('Billing reads without payment credentials', (group) => {
  const sandbox = sinon.createSandbox()
  const controller = new PaymentController()

  group.each.setup(() => {
    const config = sandbox.stub(env, 'get').callThrough()
    config.withArgs('STRIPE_SECRET_KEY').returns('')
    config.withArgs('PADDLE_API_KEY').returns('')
  })

  group.each.teardown(() => sandbox.restore())

  test('public tiers use the configured provider for local prices', async ({ assert }) => {
    const tier = Object.assign(new SubscriptionTier(), { id: 2, slug: 'pro' })
    sandbox.stub(SubscriptionTier, 'getActiveTiers').resolves([tier])
    const products = sandbox.stub(Product, 'getProductsWithPrices').resolves([])
    const json = sandbox.stub<[{ data: BillingTierDTO[] }], void>()

    await controller.getTiers({ response: { json } } as never)

    assert.isTrue(products.calledOnceWithExactly('stripe'))
    assert.isTrue(json.calledOnce)
    const [plan] = json.firstCall.args[0].data
    assert.equal(plan.tier.slug, 'pro')
    assert.deepEqual(plan.prices, [])
  })

  for (const role of ['owner', 'member']) {
    test(`subscription uses the verified tenant and ${role} permissions`, async ({ assert }) => {
      const config = env.get as sinon.SinonStub
      config.withArgs('PAYMENT_PROVIDER').returns('paddle')
      const active = sandbox.stub(Subscription, 'getActiveForTenant').resolves(null)
      const customer = sandbox.stub(PaymentCustomer, 'findByTenant').resolves(new PaymentCustomer())
      const json = sandbox.stub()
      const ctx = {
        request: { validateUsing: sandbox.stub().resolves({ tenantId: 7 }) },
        tenant: { id: 7, membership: { role } },
        response: { json },
      }

      await controller.getSubscription(ctx as never)

      const canManage = role === 'owner'
      assert.isTrue(active.calledOnceWith(7))
      if (canManage) assert.isTrue(customer.calledOnceWithExactly(7, 'paddle'))
      else assert.isTrue(customer.notCalled)
      assert.isTrue(
        json.calledOnceWithExactly({
          data: { subscription: null, canManage, hasPaymentMethod: canManage },
        })
      )
    })
  }

  test('a different displayed tenant is rejected before any subscription read', async ({
    assert,
  }) => {
    const active = sandbox.stub(Subscription, 'getActiveForTenant')
    const badRequest = sandbox.stub()
    await controller.getSubscription({
      request: { validateUsing: sandbox.stub().resolves({ tenantId: 7 }) },
      tenant: { id: 8, membership: { role: 'owner' } },
      response: { badRequest },
    } as never)

    assert.isTrue(badRequest.calledWithMatch({ error: 'TenantMismatch' }))
    assert.isTrue(active.notCalled)
  })
})

test.group('PaymentController - billing actions', (group) => {
  const controller = new PaymentController()

  group.each.teardown(() => sinon.restore())

  function createContext(body: Record<string, unknown>): {
    ctx: never
    status: sinon.SinonStub
    json: sinon.SinonStub
    badRequest: sinon.SinonStub
  } {
    const json = sinon.stub()
    const status = sinon.stub().returns({ json })
    const badRequest = sinon.stub()
    const ctx = {
      request: { validateUsing: sinon.stub().resolves({ tenantId: 7, ...body }) },
      auth: { user: { id: 5 } },
      tenant: { id: 7, membership: { role: 'owner' } },
      response: { json, status, badRequest },
    }
    return { ctx: ctx as never, status, json, badRequest }
  }

  function stubService(methods: Partial<Record<keyof PaymentService, sinon.SinonStub>>): void {
    sinon.stub(PaymentService, 'create').resolves(methods as unknown as PaymentService)
  }

  test('checkout passes the discount code and its user on', async ({ assert }) => {
    const createCheckoutSession = sinon.stub().resolves({ sessionId: 'cs_1', url: 'https://pay' })
    stubService({ createCheckoutSession })
    const { ctx, json } = createContext({ priceId: 3, discountCode: 'SAVE' })

    await controller.createCheckout(ctx)

    const [input] = createCheckoutSession.firstCall.args
    assert.containSubset(input, { tenantId: 7, priceId: 3, userId: 5, discountCode: 'SAVE' })
    assert.isTrue(json.calledOnceWith({ data: { sessionId: 'cs_1', url: 'https://pay' } }))
  })

  test('checkout reports why the request was refused', async ({ assert }) => {
    const refusal = new BillingRequestError('SubscriptionConflict', 'Already subscribed', 409)
    stubService({ createCheckoutSession: sinon.stub().rejects(refusal) })
    const { ctx, status, json } = createContext({ priceId: 3 })

    await controller.createCheckout(ctx)

    assert.isTrue(status.calledOnceWith(409))
    assert.isTrue(
      json.calledOnceWith({ error: 'SubscriptionConflict', message: 'Already subscribed' })
    )
  })

  test('provider error messages are logged, not shown', async ({ assert }) => {
    const failure = sinon.stub().rejects(new Error('No such customer: cus_secret'))
    stubService({
      createCheckoutSession: failure,
      createCustomerPortalSession: failure,
      getCurrentSubscription: sinon.stub().resolves({ providerSubscriptionId: 'sub_1' }),
      cancelSubscription: failure,
    })
    const log = sinon.stub(logger, 'error')
    const actions = {
      CheckoutError: 'createCheckout',
      PortalError: 'createPortal',
      CancelError: 'cancelSubscription',
    } as const

    for (const [error, action] of Object.entries(actions)) {
      const { ctx, badRequest } = createContext({ priceId: 3 })
      await controller[action](ctx)

      const [body] = badRequest.firstCall.args
      assert.equal(body.error, error)
      assert.notInclude(body.message, 'cus_secret')
    }
    assert.equal(log.callCount, 3)
  })

  test('cancelling tells until when access continues', async ({ assert }) => {
    const subscription = Object.assign(new Subscription(), {
      providerSubscriptionId: 'sub_1',
      expiresAt: DateTime.fromISO('2026-04-01T12:00:00'),
    })
    stubService({
      getCurrentSubscription: sinon.stub().resolves(subscription),
      cancelSubscription: sinon.stub().resolves(),
    })
    const { ctx, json } = createContext({})

    await controller.cancelSubscription(ctx)

    assert.include(json.firstCall.args[0].message, 'You keep access until 2026-04-01')
  })
})

test.group('PaymentController return URL validation', () => {
  test('accepts same-origin URLs', ({ assert }) => {
    assert.isTrue(isValidReturnUrl('https://app.example.com/billing', 'https://app.example.com'))
  })

  test('rejects scheme downgrade with same host', ({ assert }) => {
    assert.isFalse(isValidReturnUrl('http://app.example.com/billing', 'https://app.example.com'))
  })

  test('rejects cross-origin URLs', ({ assert }) => {
    assert.isFalse(isValidReturnUrl('https://evil.example.com/billing', 'https://app.example.com'))
  })
})
