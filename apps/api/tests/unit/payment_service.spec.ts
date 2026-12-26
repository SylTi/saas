import { test } from '@japa/runner'
import sinon from 'sinon'
import PaymentService from '#services/payment_service'
import DiscountCode from '#models/discount_code'
import PaymentCustomer from '#models/payment_customer'
import Price from '#models/price'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import Tenant from '#models/tenant'
import DiscountCodeService from '#services/discount_code_service'
import { systemOps } from '#services/system_operation_service'
import type { PaymentProvider } from '#services/types/payment_provider'
import { DateTime } from 'luxon'

const SUBSCRIPTION = {
  id: 4,
  tenantId: 7,
  providerName: 'stripe',
  providerSubscriptionId: 'sub_1',
} as unknown as Subscription

function createService(isSubscriptionCancelled: sinon.SinonStub): PaymentService {
  return new PaymentService({
    name: 'stripe',
    cancelSubscription: sinon.stub().rejects(new Error('provider refused')),
    isSubscriptionCancelled,
  } as unknown as PaymentProvider)
}

test.group('PaymentService - cancelSubscription', (group) => {
  let update: sinon.SinonStub

  group.each.setup(() => {
    const context = sinon.stub(systemOps, 'withTenantContext')
    context.callsFake((async (_tenantId: number, callback: (trx: never) => Promise<unknown>) =>
      callback({} as never)) as typeof systemOps.withTenantContext)
    update = sinon.stub().resolves()
    const query = { where: sinon.stub().returnsThis(), update }
    sinon.stub(Subscription, 'query').returns(query as never)
  })
  group.each.teardown(() => sinon.restore())

  test('succeeds when the subscription is already cancelled at the provider', async ({
    assert,
  }) => {
    const lookup = sinon.stub().resolves(true)

    await createService(lookup).cancelSubscription(SUBSCRIPTION)

    assert.isTrue(lookup.calledOnceWithExactly('sub_1'))
    // Shown at once, before the webhook of the provider arrives
    assert.deepEqual(update.args, [[{ cancelAtPeriodEnd: true, pauseAtPeriodEnd: false }]])
  })

  test('reports the provider error when the subscription is still running', async ({ assert }) => {
    for (const lookup of [
      sinon.stub().resolves(false),
      sinon.stub().rejects(new Error('lookup failed')),
    ]) {
      await assert.rejects(
        () => createService(lookup).cancelSubscription(SUBSCRIPTION),
        'provider refused'
      )
    }
    assert.isFalse(update.called)
  })
})

function queryStub(result: unknown): never {
  const rows = Promise.resolve(result)
  return {
    where: sinon.stub().returnsThis(),
    preload: sinon.stub().returnsThis(),
    first: sinon.stub().resolves(result),
    firstOrFail: sinon.stub().resolves(result),
    then: rows.then.bind(rows),
  } as never
}

function stubRlsContexts(): void {
  sinon
    .stub(systemOps, 'withSystemContext')
    .callsFake((async (callback: (trx: never) => Promise<unknown>) =>
      callback({} as never)) as typeof systemOps.withSystemContext)
  sinon
    .stub(systemOps, 'withTenantContext')
    .callsFake((async (_tenantId: number, callback: (trx: never) => Promise<unknown>) =>
      callback({} as never)) as typeof systemOps.withTenantContext)
}

const TENANT = { id: 7, name: 'Workspace', owner: { email: 'owner@example.test' } }
const CHECKOUT = {
  tenantId: 7,
  priceId: 3,
  userId: 5,
  successUrl: 'https://app.example.test/success',
  cancelUrl: 'https://app.example.test/cancel',
}

test.group('PaymentService - createCheckoutSession', (group) => {
  let createSession: sinon.SinonStub
  let service: PaymentService

  group.each.setup(() => {
    stubRlsContexts()
    sinon.stub(Tenant, 'query').returns(queryStub(TENANT))
    createSession = sinon.stub().resolves({ sessionId: 'cs_1', url: 'https://pay.example.test' })
    service = new PaymentService({
      name: 'stripe',
      createCheckoutSession: createSession,
    } as unknown as PaymentProvider)
  })
  group.each.teardown(() => sinon.restore())

  function stubCurrent(tierSlug: string | null, values: Partial<Subscription> = {}): void {
    if (!tierSlug) {
      sinon.stub(Subscription, 'getActiveForTenant').resolves(null)
      return
    }
    const subscription = Object.assign(new Subscription(), { status: 'active', ...values })
    subscription.$setRelated('tier', Object.assign(new SubscriptionTier(), { slug: tierSlug }))
    sinon.stub(Subscription, 'getActiveForTenant').resolves(subscription)
  }

  function stubPrice(tierIsActive = true, trialDays: number | null = null): void {
    const price = {
      currency: 'USD',
      unitAmount: 2000,
      trialDays,
      product: { tier: { isActive: tierIsActive } },
    }
    sinon.stub(Price, 'query').returns(queryStub(price))
  }

  function stubDiscount(values: Partial<DiscountCode>, discountApplied: number): void {
    sinon.stub(DiscountCodeService.prototype, 'validateCode').resolves({
      valid: true,
      discountCode: Object.assign(new DiscountCode(), { id: 11, code: 'SAVE', ...values }),
      originalAmount: 2000,
      discountedAmount: 2000 - discountApplied,
      discountApplied,
    })
  }

  const past = DateTime.now().minus({ days: 1 })
  const future = DateTime.now().plus({ days: 1 })

  test('allows a checkout: {0}')
    .with([
      ['no subscription', null, {}],
      ['free tier', 'free', {}],
      ['running local trial', 'tier1', { expiresAt: future }],
      ['ended local trial', 'tier1', { expiresAt: past }],
      ['paid tier granted by an administrator', 'tier1', { expiresAt: null }],
      ['free tier managed by the provider', 'free', { providerSubscriptionId: 'sub_1' }],
    ] as Array<[string, string | null, Partial<Subscription>]>)
    .run(async ({ assert }, [, tierSlug, values]) => {
      stubCurrent(tierSlug, values)
      stubPrice()

      const result = await service.createCheckoutSession(CHECKOUT)

      assert.equal(result.sessionId, 'cs_1')
      assert.isTrue(createSession.calledOnce)
    })

  test('refuses a second checkout: {0}')
    .with([
      ['running subscription', { providerName: 'stripe', expiresAt: future }],
      ['renewal not reported yet', { providerName: 'stripe', expiresAt: past }],
      ['subscription of another provider', { providerName: 'paddle', expiresAt: future }],
    ] as Array<[string, Partial<Subscription>]>)
    .run(async ({ assert }, [, values]) => {
      stubCurrent('tier1', { providerSubscriptionId: 'sub_1', ...values })
      const validate = sinon.stub(DiscountCodeService.prototype, 'validateCode')

      const error = await service
        .createCheckoutSession({ ...CHECKOUT, discountCode: 'SAVE' })
        .catch((reason: unknown) => reason)

      assert.containSubset(error, { type: 'SubscriptionConflict', status: 409 })
      assert.isTrue(validate.notCalled)
      assert.isTrue(createSession.notCalled)
    })

  test('refuses the price of an inactive tier', async ({ assert }) => {
    stubCurrent(null)
    stubPrice(false)

    await assert.rejects(
      () => service.createCheckoutSession(CHECKOUT),
      'Price not found or inactive'
    )
    assert.isTrue(createSession.notCalled)
  })

  test('hands the discount and who used it to the provider', async ({ assert }) => {
    stubCurrent('free')
    stubPrice()
    // PostgreSQL returns numeric columns as strings
    stubDiscount({ discountType: 'percent', discountValue: '12.50' as unknown as number }, 250)

    await service.createCheckoutSession({ ...CHECKOUT, discountCode: 'save' })

    const [params] = createSession.firstCall.args
    assert.deepEqual(params.discount, {
      code: 'SAVE',
      type: 'percent',
      value: 12.5,
      currency: 'usd',
    })
    assert.deepEqual(params.metadata, { discount_code_id: '11', discount_used_by: '5' })
  })

  test('never discounts more than the price', async ({ assert }) => {
    stubCurrent('free')
    stubPrice()
    stubDiscount({ discountType: 'fixed', discountValue: 5000 }, 2000)

    await service.createCheckoutSession({ ...CHECKOUT, discountCode: 'SAVE' })

    assert.equal(createSession.firstCall.args[0].discount.value, 2000)
  })

  test('starts the trial of the price for a tenant that never had one', async ({ assert }) => {
    stubCurrent('free')
    stubPrice(true, 14)
    const hasHadTrial = sinon.stub(Subscription, 'hasHadTrial').resolves(false)

    await service.createCheckoutSession(CHECKOUT)

    assert.isTrue(hasHadTrial.calledOnceWith(7))
    assert.equal(createSession.firstCall.args[0].trialDays, 14)
  })

  test('gives no second trial to a tenant that already had one', async ({ assert }) => {
    stubCurrent('free')
    stubPrice(true, 14)
    sinon.stub(Subscription, 'hasHadTrial').resolves(true)

    await service.createCheckoutSession(CHECKOUT)

    assert.notProperty(createSession.firstCall.args[0], 'trialDays')
  })

  test('asks for no trial when the price has none', async ({ assert }) => {
    stubCurrent(null)
    stubPrice()
    const hasHadTrial = sinon.stub(Subscription, 'hasHadTrial')

    await service.createCheckoutSession(CHECKOUT)

    assert.isTrue(hasHadTrial.notCalled)
    assert.notProperty(createSession.firstCall.args[0], 'trialDays')
  })

  test('refuses a trial the provider cannot start instead of charging at once', async ({
    assert,
  }) => {
    service = new PaymentService({
      name: 'paddle',
      createCheckoutSession: createSession,
    } as unknown as PaymentProvider)
    stubCurrent(null)
    stubPrice(true, 14)

    const error = await service.createCheckoutSession(CHECKOUT).catch((reason: unknown) => reason)

    assert.containSubset(error, { type: 'CheckoutError', status: 400 })
    assert.isTrue(createSession.notCalled)
  })

  test('refuses an invalid discount code instead of ignoring it', async ({ assert }) => {
    stubCurrent('free')
    stubPrice()
    sinon.stub(DiscountCodeService.prototype, 'validateCode').resolves({
      valid: false,
      originalAmount: 2000,
      discountedAmount: 2000,
      discountApplied: 0,
      message: 'Discount code has expired',
    })

    const error = await service
      .createCheckoutSession({ ...CHECKOUT, discountCode: 'OLD' })
      .catch((reason: unknown) => reason)

    assert.containSubset(error, {
      type: 'InvalidDiscountCode',
      status: 400,
      message: 'Discount code has expired',
    })
    assert.isTrue(createSession.notCalled)
  })
})

test.group('PaymentService - createCustomerPortalSession', (group) => {
  group.each.setup(() => {
    stubRlsContexts()
    sinon.stub(Tenant, 'query').returns(queryStub(TENANT))
    sinon
      .stub(PaymentCustomer, 'findByTenant')
      .resolves(
        Object.assign(new PaymentCustomer(), { provider: 'paddle', providerCustomerId: 'ctm_1' })
      )
  })
  group.each.teardown(() => sinon.restore())

  test('opens the portal for {1}: {2}')
    .with([
      [[9], 'an administrator of the only linked workspace', true],
      [[5, 5], 'the owner of all linked workspaces', true],
      [[5, 9], 'the owner of some linked workspaces', false],
      [[9, 9], 'an administrator of a shared customer', false],
    ] as Array<[number[], string, boolean]>)
    .run(async ({ assert }, [ownerIds, , allowed]) => {
      sinon
        .stub(PaymentCustomer, 'query')
        .returns(queryStub(ownerIds.map((ownerId) => ({ tenant: { ownerId } }))))
      const openPortal = sinon.stub().resolves({ url: 'https://portal.example.test' })
      const service = new PaymentService({
        name: 'paddle',
        createCustomerPortalSession: openPortal,
      } as unknown as PaymentProvider)
      const open = (): Promise<unknown> =>
        service.createCustomerPortalSession(7, 'https://app.example.test/billing', 5)

      if (allowed) await open()
      else await assert.rejects(open, /shared with other workspaces/)
      assert.equal(openPortal.called, allowed)
    })
})
