import { test } from '@japa/runner'
import request from 'supertest'
import { DateTime } from 'luxon'
import Coupon from '#models/coupon'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import SubscriptionService from '#services/subscription_service'
import type Tenant from '#models/tenant'
import { truncateAllTables } from '../bootstrap.js'
import {
  adminDb,
  BASE_URL,
  createTenant,
  loginAndGetCookie,
  uniqueId,
} from './helpers/plugin_purchase_fixtures.js'

async function activeRows(tenantId: number): Promise<Array<Record<string, unknown>>> {
  return adminDb().from('subscriptions').where({ tenant_id: tenantId, status: 'active' })
}

test.group('Billing integrity', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  async function createWorkspace(): Promise<{ tenant: Tenant; cookies: string[] }> {
    const { tenant, owner } = await createTenant()
    await adminDb().from('subscriptions').where('tenant_id', tenant.id).delete()
    return { tenant, cookies: await loginAndGetCookie(owner.email) }
  }

  test('the database refuses a second active subscription', async ({ assert }) => {
    const { tenant } = await createWorkspace()
    const tier = await SubscriptionTier.findBySlugOrFail('tier1')
    await Subscription.createForTenant(tenant.id, tier.id)

    await assert.rejects(
      () => Subscription.createForTenant(tenant.id, tier.id),
      /subscriptions_one_active_per_tenant/
    )
  })

  test('concurrent tier changes leave one active subscription', async ({ assert }) => {
    const { tenant } = await createWorkspace()
    const service = new SubscriptionService()

    await Promise.all([
      service.updateTenantSubscription(tenant.id, 'tier1'),
      service.updateTenantSubscription(tenant.id, 'tier2'),
    ])

    assert.lengthOf(await activeRows(tenant.id), 1)
  })

  test('the expiry job ends a trial and leaves a renewing subscription alone', async ({
    assert,
  }) => {
    const trial = await createWorkspace()
    const paying = await createWorkspace()
    const tier = await SubscriptionTier.findBySlugOrFail('tier1')
    const yesterday = DateTime.now().minus({ days: 1 })
    await Subscription.createForTenant(trial.tenant.id, tier.id, yesterday)
    await Subscription.createWithProvider(
      paying.tenant.id,
      tier.id,
      'stripe',
      `sub_${uniqueId()}`,
      yesterday
    )

    const expired = await new SubscriptionService().processExpiredSubscriptions()

    assert.deepEqual(
      expired.map(({ tenantId }) => tenantId),
      [trial.tenant.id]
    )
    const [trialRow] = await activeRows(trial.tenant.id)
    const [payingRow] = await activeRows(paying.tenant.id)
    assert.notEqual(trialRow.tier_id, tier.id)
    assert.equal(payingRow.tier_id, tier.id)
  })

  test('a coupon in another currency is refused and can still be used', async ({ assert }) => {
    const { tenant, cookies } = await createWorkspace()
    const euro = await Coupon.create({
      code: `EUR${uniqueId()}`,
      creditAmount: 500,
      currency: 'eur',
      isActive: true,
    })
    const dollar = await Coupon.create({
      code: `USD${uniqueId()}`,
      creditAmount: 700,
      currency: 'usd',
      isActive: true,
    })
    const redeem = (coupon: Coupon): request.Test =>
      request(BASE_URL)
        .post('/api/v1/billing/redeem-coupon')
        .set('Cookie', cookies)
        .set('X-Tenant-ID', String(tenant.id))
        .send({ code: coupon.code, tenantId: tenant.id })

    await redeem(dollar).expect(200)
    const refused = await redeem(euro).expect(400)

    assert.equal(refused.body.error, 'CurrencyMismatch')
    const row = await adminDb().from('tenants').where('id', tenant.id).firstOrFail()
    assert.deepEqual([Number(row.balance), row.balance_currency], [700, 'usd'])
    await euro.refresh()
    assert.isTrue(euro.isRedeemable())
  })
})
