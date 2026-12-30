import { test } from '@japa/runner'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import type { Assert } from '@japa/assert'
import type { PluginBillingService, PluginHttpContext, PluginManifest } from '@saas/plugins-core'
import type PluginPurchasablePrice from '#models/plugin_purchasable_price'
import type { ResolvedTenantSubscription } from '#services/tenant_subscription_resolver'
import {
  createPluginBillingService,
  PluginBillingError,
  type PluginBillingDeps,
} from '#services/plugins/plugin_billing_service'
import type { TrustedPluginRequestScope } from '#services/plugins/routes_registrar'

const SCOPE: TrustedPluginRequestScope = {
  tenantId: 5,
  actorUserId: 21,
  actorRole: 'owner',
  requestIp: null,
  requestUserAgent: null,
}

const CTX: PluginHttpContext = { tenant: { id: 5 }, auth: { user: { id: 21 } } }
/** Context the host issued for a public tenant route, a job or a tenant transaction */
const TENANT_ONLY_CTX: PluginHttpContext = {
  plugin: { id: 'shop', tenantId: 7, grantedCapabilities: [] },
}
const CHECKOUT = {
  sku: 'credits-500',
  successUrl: 'http://localhost:3000/apps/shop?purchase=ok',
  cancelUrl: 'http://localhost:3000/apps/shop',
}

function createManifest(): PluginManifest {
  return {
    pluginId: 'shop',
    packageName: '@plugins/shop',
    version: '1.0.0',
    tier: 'B',
    requestedCapabilities: [],
    purchasables: [
      { sku: 'credits-500', displayName: '500 credits', description: 'Starter pack' },
      { sku: 'credits-2000', displayName: '2000 credits' },
    ],
  }
}

function createPrice(overrides: Partial<PluginPurchasablePrice> = {}): PluginPurchasablePrice {
  return {
    id: 8,
    pluginId: 'shop',
    sku: 'credits-500',
    provider: 'stripe',
    providerPriceId: 'price_500',
    currency: 'usd',
    unitAmount: 1999,
    isActive: true,
    ...overrides,
  } as PluginPurchasablePrice
}

test.group('Plugin billing service', (group) => {
  const sandbox = sinon.createSandbox()
  let granted: Set<string>
  let deps: PluginBillingDeps
  let createPurchaseCheckout: sinon.SinonStub

  group.each.setup(() => {
    granted = new Set(['app:billing:read', 'app:billing:purchase'])
    createPurchaseCheckout = sandbox.stub().resolves({ sessionId: 'cs_1', url: 'https://pay' })
    deps = {
      hasCapability: (_pluginId, capability) => granted.has(capability),
      getRequestScope: (ctx) => (ctx === CTX ? SCOPE : null),
      getTenantId: (ctx) =>
        ctx === CTX
          ? SCOPE.tenantId
          : ctx === TENANT_ONLY_CTX
            ? TENANT_ONLY_CTX.plugin!.tenantId!
            : null,
      resolveSubscription: sandbox.stub().resolves({
        tier: { slug: 'pro', name: 'Pro', level: 2, isFree: false },
        subscription: { expiresAt: DateTime.fromISO('2027-01-01T00:00:00.000Z', { zone: 'utc' }) },
      } as unknown as ResolvedTenantSubscription),
      listActivePrices: sandbox.stub().resolves([]),
      findActivePrice: sandbox.stub().resolves(createPrice()),
      canManageBilling: sandbox.stub().resolves(true),
      createPaymentGateway: sandbox
        .stub()
        .resolves({ providerName: 'stripe', createPurchaseCheckout }),
      configuredProvider: () => 'stripe',
      frontendOrigin: () => 'http://localhost:3000',
      registerPurchaseHandler: sandbox.stub().returns(() => {}),
      registerRefundHandler: sandbox.stub().returns(() => {}),
    }
  })

  group.each.teardown(() => {
    sandbox.restore()
  })

  function createService(): PluginBillingService {
    return createPluginBillingService({ pluginId: 'shop', manifest: createManifest(), deps })
  }

  async function assertBillingError(
    assert: Assert,
    promise: Promise<unknown>,
    code: string
  ): Promise<void> {
    try {
      await promise
      assert.fail(`Expected ${code}`)
    } catch (error) {
      assert.instanceOf(error, PluginBillingError)
      assert.equal((error as PluginBillingError).code, code)
    }
  }

  test('getSubscription returns the tenant tier from an active subscription', async ({
    assert,
  }) => {
    const subscription = await createService().getSubscription(CTX)

    assert.deepEqual(subscription, {
      tier: { slug: 'pro', name: 'Pro', level: 2, isFree: false },
      source: 'subscription',
      expiresAt: '2027-01-01T00:00:00.000Z',
    })
    assert.isTrue((deps.resolveSubscription as sinon.SinonStub).calledOnceWith(5))
  })

  test('getSubscription reports the default tier when there is no subscription', async ({
    assert,
  }) => {
    ;(deps.resolveSubscription as sinon.SinonStub).resolves({
      tier: { slug: 'free', name: 'Free', level: 0, isFree: true },
      subscription: null,
    })

    const subscription = await createService().getSubscription(CTX)

    assert.equal(subscription.source, 'default')
    assert.isNull(subscription.expiresAt)
    assert.equal(subscription.tier.slug, 'free')
  })

  test('getSubscription requires app:billing:read', async ({ assert }) => {
    granted.delete('app:billing:read')
    await assertBillingError(
      assert,
      createService().getSubscription(CTX),
      'E_BILLING_CAPABILITY_DENIED'
    )
  })

  test('rejects contexts not issued by the host route registrar', async ({ assert }) => {
    const forged: PluginHttpContext = { tenant: { id: 999 }, auth: { user: { id: 1 } } }
    await assertBillingError(
      assert,
      createService().getSubscription(forged),
      'E_BILLING_UNTRUSTED_CONTEXT'
    )
    assert.isTrue((deps.resolveSubscription as sinon.SinonStub).notCalled)
  })

  test('getSubscription reads the plan of the trusted tenant of a context without a user', async ({
    assert,
  }) => {
    const subscription = await createService().getSubscription(TENANT_ONLY_CTX)

    assert.equal(subscription.tier.slug, 'pro')
    assert.isTrue((deps.resolveSubscription as sinon.SinonStub).calledOnceWith(7))
  })

  test('purchase methods still require a signed-in member', async ({ assert }) => {
    await assertBillingError(
      assert,
      createService().listPurchasables(TENANT_ONLY_CTX),
      'E_BILLING_UNTRUSTED_CONTEXT'
    )
    await assertBillingError(
      assert,
      createService().createPurchaseCheckout(TENANT_ONLY_CTX, CHECKOUT),
      'E_BILLING_UNTRUSTED_CONTEXT'
    )
    assert.isTrue((deps.listActivePrices as sinon.SinonStub).notCalled)
    assert.isTrue(createPurchaseCheckout.notCalled)
  })

  test('listPurchasables joins active prices with declared SKUs only', async ({ assert }) => {
    ;(deps.listActivePrices as sinon.SinonStub).resolves([
      createPrice(),
      createPrice({ id: 9, sku: 'credits-2000', unitAmount: 5999 }),
      createPrice({ id: 10, sku: 'no-longer-declared', unitAmount: 1 }),
    ])

    const offers = await createService().listPurchasables(CTX)

    assert.isTrue((deps.listActivePrices as sinon.SinonStub).calledOnceWith('shop', 'stripe'))
    assert.deepEqual(offers, [
      {
        sku: 'credits-500',
        displayName: '500 credits',
        description: 'Starter pack',
        currency: 'usd',
        unitAmount: 1999,
      },
      {
        sku: 'credits-2000',
        displayName: '2000 credits',
        description: null,
        currency: 'usd',
        unitAmount: 5999,
      },
    ])
  })

  test('listPurchasables requires app:billing:purchase', async ({ assert }) => {
    granted.delete('app:billing:purchase')
    await assertBillingError(
      assert,
      createService().listPurchasables(CTX),
      'E_BILLING_CAPABILITY_DENIED'
    )
  })

  test('createPurchaseCheckout starts a provider checkout for the buyer tenant', async ({
    assert,
  }) => {
    const result = await createService().createPurchaseCheckout(CTX, CHECKOUT)

    assert.deepEqual(result, { sessionId: 'cs_1', url: 'https://pay' })
    assert.isTrue(
      (deps.findActivePrice as sinon.SinonStub).calledOnceWith('shop', 'credits-500', 'stripe')
    )
    assert.deepEqual(createPurchaseCheckout.firstCall.args[0], {
      tenantId: 5,
      price: createPrice(),
      purchasedByUserId: 21,
      successUrl: CHECKOUT.successUrl,
      cancelUrl: CHECKOUT.cancelUrl,
    })
  })

  test('createPurchaseCheckout rejects undeclared SKUs', async ({ assert }) => {
    await assertBillingError(
      assert,
      createService().createPurchaseCheckout(CTX, { ...CHECKOUT, sku: 'credits-999' }),
      'E_PURCHASABLE_UNKNOWN'
    )
    assert.isTrue(createPurchaseCheckout.notCalled)
  })

  test('createPurchaseCheckout rejects return URLs outside the app origin', async ({ assert }) => {
    await assertBillingError(
      assert,
      createService().createPurchaseCheckout(CTX, {
        ...CHECKOUT,
        successUrl: 'https://evil.example.com/ok',
      }),
      'E_INVALID_RETURN_URL'
    )
    await assertBillingError(
      assert,
      createService().createPurchaseCheckout(CTX, { ...CHECKOUT, cancelUrl: 'not a url' }),
      'E_INVALID_RETURN_URL'
    )
    assert.isTrue(createPurchaseCheckout.notCalled)
  })

  test('createPurchaseCheckout requires billing-manage permission', async ({ assert }) => {
    ;(deps.canManageBilling as sinon.SinonStub).resolves(false)

    await assertBillingError(
      assert,
      createService().createPurchaseCheckout(CTX, CHECKOUT),
      'E_BILLING_FORBIDDEN'
    )
    assert.isTrue((deps.canManageBilling as sinon.SinonStub).calledOnceWith(SCOPE))
    assert.isTrue(createPurchaseCheckout.notCalled)
  })

  test('createPurchaseCheckout fails when the SKU has no active price', async ({ assert }) => {
    ;(deps.findActivePrice as sinon.SinonStub).resolves(null)

    await assertBillingError(
      assert,
      createService().createPurchaseCheckout(CTX, CHECKOUT),
      'E_PURCHASABLE_UNAVAILABLE'
    )
  })

  test('onPurchaseCompleted registers the handler under the plugin ID', ({ assert }) => {
    const handler = async (): Promise<void> => {}

    createService().onPurchaseCompleted(handler)

    assert.isTrue((deps.registerPurchaseHandler as sinon.SinonStub).calledOnceWith('shop', handler))
  })

  test('onPurchaseCompleted requires app:billing:purchase', ({ assert }) => {
    granted.delete('app:billing:purchase')

    assert.throws(() => createService().onPurchaseCompleted(async () => {}), PluginBillingError)
    assert.isTrue((deps.registerPurchaseHandler as sinon.SinonStub).notCalled)
  })

  test('onPurchaseRefunded registers the handler under the plugin ID', ({ assert }) => {
    const handler = async (): Promise<void> => {}

    createService().onPurchaseRefunded(handler)

    assert.isTrue((deps.registerRefundHandler as sinon.SinonStub).calledOnceWith('shop', handler))
  })

  test('onPurchaseRefunded requires app:billing:purchase', ({ assert }) => {
    granted.delete('app:billing:purchase')

    assert.throws(() => createService().onPurchaseRefunded(async () => {}), PluginBillingError)
    assert.isTrue((deps.registerRefundHandler as sinon.SinonStub).notCalled)
  })

  test('errors map to HTTP status and the standard error body', ({ assert }) => {
    const error = new PluginBillingError('E_PURCHASABLE_UNKNOWN', 'Unknown SKU')

    assert.equal(error.status, 404)
    assert.deepEqual(error.toResponse(), { error: 'E_PURCHASABLE_UNKNOWN', message: 'Unknown SKU' })
  })
})
