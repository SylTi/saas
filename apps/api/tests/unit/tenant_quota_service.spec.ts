import { test } from '@japa/runner'
import sinon from 'sinon'
import Tenant from '#models/tenant'
import SubscriptionTier from '#models/subscription_tier'
import { TenantQuotaService } from '#services/tenant_quota_service'

test.group('TenantQuotaService.getEffectiveLimits', (group) => {
  const service = new TenantQuotaService()

  group.each.teardown(() => sinon.restore())

  function createTenant(): Tenant {
    return Object.assign(new Tenant(), { id: 1, maxMembers: null, quotaOverrides: {} })
  }

  test('fails instead of reporting unlimited members when the tier lookup fails', async ({
    assert,
  }) => {
    const tenant = createTenant()
    sinon.stub(tenant, 'getSubscriptionTier').rejects(new Error('tier lookup failed'))

    await assert.rejects(() => service.getEffectiveLimits(tenant), 'tier lookup failed')
  })

  test('uses the limits of the subscription tier', async ({ assert }) => {
    const tenant = createTenant()
    const tier = Object.assign(new SubscriptionTier(), {
      level: 1,
      maxTeamMembers: 20,
      features: { quotas: { maxPendingInvitations: 7 } },
    })
    sinon.stub(tenant, 'getSubscriptionTier').resolves(tier)

    assert.deepEqual(await service.getEffectiveLimits(tenant), {
      members: 20,
      pendingInvitations: 7,
      authTokensPerTenant: 500,
      authTokensPerUser: 100,
    })
  })

  test('gives a tenant without a plan the lowest value of every limit', async ({ assert }) => {
    const tenant = createTenant()
    const free = Object.assign(new SubscriptionTier(), {
      slug: 'free',
      isActive: false,
      level: 0,
      maxTeamMembers: 3,
      features: { quotas: { maxAuthTokensPerTenant: 5, maxAuthTokensPerUser: 2 } },
    })
    sinon.stub(SubscriptionTier, 'findBySlug').resolves(free)
    sinon.stub(tenant, 'getActiveSubscription').resolves(null)

    // 1 is the lowest value that a tier or a tenant can be given
    assert.deepEqual(await service.getEffectiveLimits(tenant), {
      members: 1,
      pendingInvitations: 1,
      authTokensPerTenant: 1,
      authTokensPerUser: 1,
    })
  })
})

test.group('Tenant balance', () => {
  test('is a number although PostgreSQL returns numeric columns as strings', ({ assert }) => {
    const tenant = Tenant.$createFromAdapterResult({ id: 1, balance: '100.50' })
    assert.strictEqual(tenant?.balance, 100.5)
  })
})
