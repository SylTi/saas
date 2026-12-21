import { test } from '@japa/runner'
import type { BillingTierDTO } from '@saas/shared'
import sinon from 'sinon'
import PaymentController, { isValidReturnUrl } from '#controllers/payment_controller'
import PaymentCustomer from '#models/payment_customer'
import Product from '#models/product'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import env from '#start/env'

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
