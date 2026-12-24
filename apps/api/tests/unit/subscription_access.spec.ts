import { test } from '@japa/runner'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import Tenant from '#models/tenant'
import { systemOps } from '#services/system_operation_service'
import { resolveTenantSubscription } from '#services/tenant_subscription_resolver'

const PAST = DateTime.now().minus({ days: 1 })
const FUTURE = DateTime.now().plus({ days: 1 })

const CASES: Array<[string, Partial<Subscription>, 'pro' | 'free']> = [
  ['no end date', { expiresAt: null, providerSubscriptionId: null }, 'pro'],
  ['running trial', { expiresAt: FUTURE, providerSubscriptionId: null }, 'pro'],
  ['ended trial', { expiresAt: PAST, providerSubscriptionId: null }, 'free'],
  ['paid period', { expiresAt: FUTURE, providerSubscriptionId: 'sub_1' }, 'pro'],
  ['renewal not reported yet', { expiresAt: PAST, providerSubscriptionId: 'sub_1' }, 'pro'],
]

test.group('Subscription access', (group) => {
  group.each.setup(() => {
    sinon
      .stub(systemOps, 'withoutSystemIdentity')
      .callsFake((async (_tenantId: number, callback: (trx: never) => Promise<unknown>) =>
        callback({} as never)) as typeof systemOps.withoutSystemIdentity)
    const freeTier = Object.assign(new SubscriptionTier(), { slug: 'free', level: 0 })
    sinon.stub(SubscriptionTier, 'getDefaultTier').resolves(freeTier)
  })
  group.each.teardown(() => sinon.restore())

  test('every reader agrees: {0}')
    .with(CASES)
    .run(async ({ assert }, [, values, expectedTier]) => {
      const proTier = Object.assign(new SubscriptionTier(), { slug: 'pro', level: 1 })
      const subscription = Object.assign(new Subscription(), { status: 'active', ...values })
      subscription.$setRelated('tier', proTier)
      sinon.stub(Subscription, 'getActiveForTenant').resolves(subscription)
      sinon.stub(Subscription, 'query').returns({
        where: sinon.stub().returnsThis(),
        preload: sinon.stub().returnsThis(),
        orderBy: sinon.stub().returnsThis(),
        first: sinon.stub().resolves(subscription),
      } as unknown as ReturnType<typeof Subscription.query>)
      const tenant = Object.assign(new Tenant(), { id: 7 })

      assert.equal(subscription.shouldExpire(), expectedTier === 'free')
      const resolved = await resolveTenantSubscription(7)
      assert.equal(resolved.tier.slug, expectedTier)
      const effectiveTier = await tenant.getSubscriptionTier()
      assert.equal(effectiveTier.slug, expectedTier)
      assert.equal(await tenant.hasAccessToTier(proTier), expectedTier === 'pro')
    })
})
