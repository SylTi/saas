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
})

test.group('Tenant balance', () => {
  test('is a number although PostgreSQL returns numeric columns as strings', ({ assert }) => {
    const tenant = Tenant.$createFromAdapterResult({ id: 1, balance: '100.50' })
    assert.strictEqual(tenant?.balance, 100.5)
  })
})
