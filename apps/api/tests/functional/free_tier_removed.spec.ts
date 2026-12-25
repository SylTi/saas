import { test } from '@japa/runner'
import request from 'supertest'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import type Tenant from '#models/tenant'
import User from '#models/user'
import MailService from '#services/mail_service'
import { createPluginBillingService } from '#services/plugins/plugin_billing_service'
import SubscriptionService from '#services/subscription_service'
import { resolveTenantSubscription } from '#services/tenant_subscription_resolver'
import { truncateAllTables } from '../bootstrap.js'
import { adminCookies } from './helpers/admin_access.js'
import { FREE_TIER_REMOVALS, restoreFreeTier } from './helpers/free_tier.js'
import {
  adminDb,
  BASE_URL,
  createTenant,
  loginAndGetCookie,
  uniqueId,
} from './helpers/plugin_purchase_fixtures.js'
import {
  createSubscriptionPrice,
  DRIVERS,
  useProviderEnv,
} from './helpers/subscription_webhook_fixtures.js'

const NO_PLAN = {
  id: 0,
  slug: 'free',
  name: 'No plan',
  description: null,
  level: 0,
  maxTeamMembers: 1,
  priceMonthly: null,
  yearlyDiscountPercent: null,
  features: {
    quotas: { maxPendingInvitations: 1, maxAuthTokensPerTenant: 1, maxAuthTokensPerUser: 1 },
  },
  isActive: false,
}

async function statuses(tenant: Tenant): Promise<string[]> {
  const rows = await adminDb().from('subscriptions').where('tenant_id', tenant.id).orderBy('id')
  return rows.map((row) => row.status)
}

for (const [state, removeFreeTier] of Object.entries(FREE_TIER_REMOVALS)) {
  test.group(`Free tier ${state}`, (group) => {
    let restoreEnv: () => void

    group.each.setup(async () => {
      await truncateAllTables()
      restoreEnv = useProviderEnv()
      await removeFreeTier()
    })
    group.each.teardown(async () => {
      sinon.restore()
      restoreEnv()
      await restoreFreeTier()
    })

    /** A workspace that is the current one of its owner, on tier1 until expiresAt */
    async function createSubscriber(expiresAt: DateTime): Promise<{ tenant: Tenant; owner: User }> {
      const { tenant, owner } = await createTenant()
      await owner.merge({ currentTenantId: tenant.id }).save()
      const tier = await SubscriptionTier.findBySlugOrFail('tier1')
      await Subscription.createForTenant(tenant.id, tier.id, expiresAt)
      return { tenant, owner }
    }

    test('a new account signs up, signs in and has no plan', async ({ assert }) => {
      sinon.stub(MailService.prototype, 'send').resolves({ success: true })
      const email = `new-${uniqueId()}@example.com`
      await request(BASE_URL)
        .post('/api/v1/auth/register')
        .send({ email, password: 'password123', passwordConfirmation: 'password123' })
        .expect((response) => assert.isBelow(response.status, 300))
      const user = await User.findByOrFail('email', email)
      await user.merge({ emailVerified: true }).save()
      const cookies = await loginAndGetCookie(email)

      const get = (path: string): request.Test =>
        request(BASE_URL).get(`/api/v1${path}`).set('Cookie', cookies).expect(200)
      const me = await get('/auth/me')
      assert.deepEqual(me.body.data.effectiveSubscriptionTier, NO_PLAN)
      const stats = await get('/dashboard/stats')
      assert.equal(stats.body.data.subscriptionTier, 'free')
      await get('/navigation/model')
      const tiers = await get('/billing/tiers')
      assert.deepEqual(
        tiers.body.data.map(({ tier }: { tier: { slug: string } }) => tier.slug),
        ['tier1', 'tier2']
      )
    })

    test('a user without a workspace has no plan', async ({ assert }) => {
      const { owner } = await createTenant()
      await owner.refresh()
      assert.isNull(owner.currentTenantId)
      const me = await request(BASE_URL)
        .get('/api/v1/auth/me')
        .set('Cookie', await loginAndGetCookie(owner.email))
        .expect(200)
      assert.deepEqual(me.body.data.effectiveSubscriptionTier, NO_PLAN)
    })

    test('an expired subscription ends without a replacement', async ({ assert }) => {
      const { tenant, owner } = await createSubscriber(DateTime.now().minus({ days: 1 }))

      const expired = await new SubscriptionService().processExpiredSubscriptions()

      assert.deepEqual(
        expired.map(({ tenantId }) => tenantId),
        [tenant.id]
      )
      assert.deepEqual(await statuses(tenant), ['expired'])
      const { tier, subscription } = await resolveTenantSubscription(tenant.id)
      assert.isNull(subscription)
      assert.equal(tier.name, 'No plan')

      // It cannot invite: only a paid plan can
      await request(BASE_URL)
        .post(`/api/v1/tenants/${tenant.id}/invitations`)
        .set('Cookie', await loginAndGetCookie(owner.email))
        .set('X-Tenant-ID', String(tenant.id))
        .send({ email: 'guest@example.com' })
        .expect(403)
    })

    for (const [name, createDriver] of Object.entries(DRIVERS)) {
      test(`a ${name} subscription ends, and comes back when it is paid again`, async ({
        assert,
      }) => {
        const driver = createDriver()
        const { tenant } = await createTenant()
        const { priceId } = await createSubscriptionPrice(name, 'tier1')
        const start = DateTime.utc(2026, 3, 1, 12)
        const input = {
          subscriptionId: `sub_${uniqueId()}`,
          priceId,
          tenantId: tenant.id,
          status: 'active',
          periodEnd: start.plus({ months: 1 }),
          at: start,
        }
        await driver.deliver(driver.started(input))

        const unpaid = { ...input, status: driver.unpaidStatus, at: start.plus({ days: 1 }) }
        await driver.deliver(driver.updated(unpaid))
        assert.deepEqual(await statuses(tenant), [driver.statuses[driver.unpaidStatus]])

        await driver.deliver(driver.updated({ ...input, at: start.plus({ days: 2 }) }))
        assert.deepEqual(await statuses(tenant), ['active'])

        await driver.deliver(driver.ended({ ...input, at: input.periodEnd }))
        assert.deepEqual(await statuses(tenant), ['cancelled'])
        const { tier } = await resolveTenantSubscription(tenant.id)
        assert.equal(tier.level, 0)
      })
    }

    test('a plugin reads "No plan" as a free default tier', async ({ assert }) => {
      const { tenant } = await createTenant()
      const manifest = { pluginId: 'shop', packageName: '@plugins/shop', version: '1.0.0' }
      const billing = createPluginBillingService({
        pluginId: 'shop',
        manifest: { ...manifest, tier: 'B', requestedCapabilities: [] },
        deps: {
          hasCapability: () => true,
          getRequestScope: () => ({
            tenantId: tenant.id,
            actorUserId: 1,
            actorRole: 'member',
            requestIp: null,
            requestUserAgent: null,
          }),
        },
      })

      assert.deepEqual(await billing.getSubscription({}), {
        tier: { slug: 'free', name: 'No plan', level: 0, isFree: true },
        source: 'default',
        expiresAt: null,
      })
    })

    test('the administrator sees which tenants have no plan', async ({ assert }) => {
      const { tenant: subscriber } = await createSubscriber(DateTime.now().plus({ days: 30 }))
      const { tenant } = await createTenant()

      const response = await request(BASE_URL)
        .get('/api/v1/admin/tenants')
        .set('Cookie', await adminCookies())
        .expect(200)

      const tierOf = (id: number): string[] => {
        const row = response.body.data.find((item: { id: number }) => item.id === id)
        return [row.subscriptionTier, row.subscriptionTierName]
      }
      const { name } = await SubscriptionTier.findBySlugOrFail('tier1')
      assert.deepEqual(tierOf(tenant.id), ['free', 'No plan'])
      assert.deepEqual(tierOf(subscriber.id), ['tier1', name])
    })

    test('an administrator can still take the plan of a tenant away', async ({ assert }) => {
      const { tenant, owner } = await createSubscriber(DateTime.now().plus({ days: 30 }))
      const cookies = await adminCookies()

      for (const url of [`/admin/tenants/${tenant.id}/tier`, `/admin/users/${owner.id}/tier`]) {
        const response = await request(BASE_URL)
          .put(`/api/v1${url}`)
          .set('Cookie', cookies)
          .send({ subscriptionTier: 'free' })
          .expect(200)
        assert.equal(response.body.data.subscriptionTier, 'free')
        assert.isNull(response.body.data.subscriptionExpiresAt)
      }

      const { tier, subscription } = await resolveTenantSubscription(tenant.id)
      assert.equal(tier.name, 'No plan')
      assert.isNull(subscription)
      // No row on the free tier, which would keep its limits and block its deletion
      assert.deepEqual(await statuses(tenant), ['cancelled'])
    })
  })
}

test.group('Free tier deactivated - existing subscriptions', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })
  group.each.teardown(restoreFreeTier)

  test('the expiry job leaves a row on the free tier alone', async ({ assert }) => {
    const { tenant } = await createTenant()
    const free = await SubscriptionTier.findBySlugOrFail('free')
    await Subscription.createForTenant(tenant.id, free.id, DateTime.now().minus({ days: 1 }))
    await FREE_TIER_REMOVALS.deactivated()

    assert.deepEqual(await new SubscriptionService().processExpiredSubscriptions(), [])
    assert.deepEqual(await statuses(tenant), ['active'])
  })

  test('a tenant subscribed to it keeps it, and can still buy a plan', async ({ assert }) => {
    const restoreEnv = useProviderEnv()
    try {
      const { tenant } = await createTenant()
      const free = await SubscriptionTier.findBySlugOrFail('free')
      await Subscription.createForTenant(tenant.id, free.id)
      await FREE_TIER_REMOVALS.deactivated()

      const { tier, subscription } = await resolveTenantSubscription(tenant.id)
      assert.equal(tier.id, free.id)
      assert.isNotNull(subscription)

      // Unpaid at first, so the free row must give way to the update that activates it
      const driver = DRIVERS.stripe()
      const { priceId, tierId } = await createSubscriptionPrice('stripe', 'tier1')
      const at = DateTime.utc(2026, 3, 1, 12)
      const input = {
        subscriptionId: `sub_${uniqueId()}`,
        priceId,
        tenantId: tenant.id,
        status: 'active',
        periodEnd: at.plus({ months: 1 }),
        at,
      }
      await driver.deliver(driver.started({ ...input, status: driver.unpaidStatus }))
      await driver.deliver(driver.updated({ ...input, at: at.plus({ hours: 1 }) }))

      const resolved = await resolveTenantSubscription(tenant.id)
      assert.equal(resolved.tier.id, tierId)
    } finally {
      restoreEnv()
    }
  })
})
