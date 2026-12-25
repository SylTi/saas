import { test } from '@japa/runner'
import request from 'supertest'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import type Tenant from '#models/tenant'
import type User from '#models/user'
import TenantMembership from '#models/tenant_membership'
import { AUDIT_EVENT_TYPES } from '#constants/audit_events'
import { AuditContext } from '#services/audit_context'
import { truncateAllTables } from '../bootstrap.js'
import { adminCookies, expectAdminOnly } from './helpers/admin_access.js'
import { adminDb, BASE_URL, createTenant, createUser } from './helpers/plugin_purchase_fixtures.js'

interface Target {
  tenant: Tenant
  owner: User
  url: string
}

interface SubscriptionRow {
  slug: string
  status: string
  expiresAt: Date | null
}

const routes = [
  {
    name: 'PUT /admin/users/:id/tier',
    source: 'updateUserTier',
    url: ({ owner }: { owner: User }) => `/api/v1/admin/users/${owner.id}/tier`,
    data: ({ tenant, owner }: Target) => ({
      id: owner.id,
      email: owner.email,
      tenantId: tenant.id,
    }),
  },
  {
    name: 'PUT /admin/tenants/:id/tier',
    source: 'updateTenantTier',
    url: ({ tenant }: { tenant: Tenant }) => `/api/v1/admin/tenants/${tenant.id}/tier`,
    data: ({ tenant }: Target) => ({ id: tenant.id, name: tenant.name }),
  },
]

/** Subscriptions of a tenant, oldest first */
async function subscriptions(tenant: Tenant): Promise<SubscriptionRow[]> {
  const rows = await adminDb()
    .from('subscriptions')
    .join('subscription_tiers', 'subscription_tiers.id', 'subscriptions.tier_id')
    .where('tenant_id', tenant.id)
    .orderBy('subscriptions.id')
    .select('slug', 'status', 'subscriptions.expires_at as expiresAt')
  return rows.map(({ slug, status, expiresAt }) => ({ slug, status, expiresAt }))
}

/** A workspace on tier1 that is the current one of its owner */
async function createTarget(): Promise<{ tenant: Tenant; owner: User }> {
  const { tenant, owner } = await createTenant()
  owner.currentTenantId = tenant.id
  await owner.save()
  await adminDb().from('subscriptions').where('tenant_id', tenant.id).delete()
  const tier = await SubscriptionTier.findBySlugOrFail('tier1')
  await Subscription.createForTenant(tenant.id, tier.id)
  return { tenant, owner }
}

const TIER1 = { slug: 'tier1', status: 'active', expiresAt: null }

for (const route of routes) {
  test.group(`Admin - ${route.name}`, (group) => {
    let audit: sinon.SinonSpy

    group.each.setup(async () => {
      await truncateAllTables()
      audit = sinon.spy(AuditContext.prototype, 'emit')
    })
    group.each.teardown(() => sinon.restore())

    async function setUp(): Promise<Target & { cookies: string[] }> {
      const target = await createTarget()
      return {
        ...target,
        url: route.url(target),
        cookies: await adminCookies(),
      }
    }

    function put(url: string, body: Record<string, unknown>): request.Test {
      return request(BASE_URL).put(url).set('Accept', 'application/json').send(body)
    }

    test('replaces the active subscription of this tenant only', async ({ assert }) => {
      const { cookies, ...target } = await setUp()
      const other = await createTarget()
      const date = DateTime.now().plus({ days: 30 }).toISODate()

      const response = await put(target.url, {
        subscriptionTier: 'tier2',
        subscriptionExpiresAt: date,
      })
        .set('Cookie', cookies)
        .expect(200)

      const [previous, current, ...others] = await subscriptions(target.tenant)
      assert.lengthOf(others, 0)
      assert.deepEqual(previous, { ...TIER1, status: 'cancelled' })
      assert.deepInclude(current, { slug: 'tier2', status: 'active' })
      assert.equal(DateTime.fromJSDate(current.expiresAt!).toISODate(), date)
      assert.deepEqual(await subscriptions(other.tenant), [TIER1])

      const { subscriptionExpiresAt, ...data } = response.body.data
      assert.deepEqual(data, { ...route.data(target), subscriptionTier: 'tier2' })
      assert.equal(new Date(subscriptionExpiresAt).getTime(), current.expiresAt!.getTime())
      assert.isTrue(
        audit.calledOnceWith(
          AUDIT_EVENT_TYPES.ADMIN_TIER_UPDATE,
          { type: 'tenant', id: target.tenant.id },
          { newTier: 'tier2', source: route.source }
        )
      )
    })

    test('ignores an end date for the free tier', async ({ assert }) => {
      const { tenant, url, cookies } = await setUp()

      const response = await put(url, {
        subscriptionTier: 'free',
        subscriptionExpiresAt: DateTime.now().plus({ days: 30 }).toISODate(),
      })
        .set('Cookie', cookies)
        .expect(200)

      assert.isNull(response.body.data.subscriptionExpiresAt)
      assert.deepEqual(await subscriptions(tenant), [
        { ...TIER1, status: 'cancelled' },
        { slug: 'free', status: 'active', expiresAt: null },
      ])
    })

    test('refuses an unknown tier and keeps the subscription', async ({ assert }) => {
      const { tenant, url, cookies } = await setUp()

      await put(url, { subscriptionTier: 'platinum' })
        .set('Cookie', cookies)
        .expect(400, { error: 'ValidationError', message: 'Invalid subscription tier' })

      assert.deepEqual(await subscriptions(tenant), [TIER1])
      assert.isFalse(audit.called)
    })

    test('refuses an inactive tier and keeps the subscription', async ({ assert }) => {
      const { tenant, url, cookies } = await setUp()
      const tier = await SubscriptionTier.findBySlugOrFail('tier2')
      await tier.merge({ isActive: false }).save()
      try {
        await put(url, { subscriptionTier: 'tier2' }).set('Cookie', cookies).expect(400, {
          error: 'ValidationError',
          message: 'This subscription tier is inactive. Activate it before you assign it.',
        })
      } finally {
        await tier.merge({ isActive: true }).save()
      }

      assert.deepEqual(await subscriptions(tenant), [TIER1])
      assert.isFalse(audit.called)
    })

    test('validates the request', async ({ assert }) => {
      const { tenant, url, cookies } = await setUp()

      for (const [body, field] of [
        [{}, 'subscriptionTier'],
        [{ subscriptionTier: 'tier2', subscriptionExpiresAt: 'soon' }, 'subscriptionExpiresAt'],
      ] as const) {
        const response = await put(url, body).set('Cookie', cookies).expect(422)
        assert.equal(response.body.errors[0].field, field)
      }
      assert.deepEqual(await subscriptions(tenant), [TIER1])
    })

    test('answers 404 for an unknown id', async () => {
      const { url, cookies } = await setUp()

      await put(url.replace(/\d+\/tier$/, '999999/tier'), { subscriptionTier: 'tier2' })
        .set('Cookie', cookies)
        .expect(404)
    })

    test('is closed to the owner and the admins of the tenant', async ({ assert }) => {
      const { tenant, owner, url } = await setUp()
      const tenantAdmin = await createUser()
      await TenantMembership.create({
        userId: tenantAdmin.id,
        tenantId: tenant.id,
        role: 'admin',
      })

      await expectAdminOnly(
        () => put(url, { subscriptionTier: 'tier2' }),
        [owner, tenantAdmin, await createUser()]
      )

      assert.deepEqual(await subscriptions(tenant), [TIER1])
    })
  })
}

test.group('Admin - tier of a user without a workspace', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  test('is refused', async ({ assert }) => {
    const user = await createUser()
    const cookies = await adminCookies()

    await request(BASE_URL)
      .put(`/api/v1/admin/users/${user.id}/tier`)
      .set('Cookie', cookies)
      .send({ subscriptionTier: 'tier1' })
      .expect(400, {
        error: 'ValidationError',
        message: 'User has no current tenant. Create a tenant first.',
      })

    assert.lengthOf(await adminDb().from('subscriptions'), 0)
  })
})
