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

/** Subscriptions that are cancelled at the provider when the tenant buys again or leaves */
async function billedIds(tenant: Tenant): Promise<Array<string | null>> {
  const rows = await adminDb().transaction((trx) =>
    Subscription.getBilledByProvider(tenant.id, trx)
  )
  return rows.map((row) => row.providerSubscriptionId)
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

  test('a paid subscription that an administrator replaces is still known as billed', async ({
    assert,
  }) => {
    const { tenant, cookies } = await createWorkspace()
    const tier = await SubscriptionTier.findBySlugOrFail('tier1')
    const providerId = `sub_${uniqueId()}`
    await Subscription.createWithProvider(tenant.id, tier.id, 'stripe', providerId)

    await new SubscriptionService().updateTenantSubscription(tenant.id, 'tier2')

    assert.deepEqual(await billedIds(tenant), [providerId])
    const response = await request(BASE_URL)
      .get(`/api/v1/billing/subscription?tenantId=${tenant.id}`)
      .set('Cookie', cookies)
      .set('X-Tenant-ID', String(tenant.id))
      .expect(200)
    const { tier: current, willRenew, willPause } = response.body.data.subscription
    assert.deepEqual([current.slug, willRenew, willPause], ['tier2', false, false])
  })

  test('a replaced subscription that nobody renews is not known as billed', async ({ assert }) => {
    const { tenant } = await createWorkspace()
    const tier = await SubscriptionTier.findBySlugOrFail('tier1')
    const service = new SubscriptionService()
    const providerId = `sub_${uniqueId()}`
    const paid = await Subscription.createWithProvider(tenant.id, tier.id, 'stripe', providerId)
    await paid.merge({ cancelAtPeriodEnd: true }).save()

    // Replaces the cancelled one, then the one that an administrator granted
    await service.updateTenantSubscription(tenant.id, 'tier2')
    await service.updateTenantSubscription(tenant.id, 'tier1')

    assert.isEmpty(await billedIds(tenant))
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
