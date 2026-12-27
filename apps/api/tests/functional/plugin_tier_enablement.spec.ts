import { test } from '@japa/runner'
import request from 'supertest'
import type { HttpContext } from '@adonisjs/core/http'
import { DateTime } from 'luxon'
import { hookRegistry, pluginRegistry, type PluginManifest } from '@saas/plugins-core'
import SubscriptionTier from '#models/subscription_tier'
import type Tenant from '#models/tenant'
import { allowEnabledPlugins } from '#services/plugins/plugin_hook_tenant_gate'
import { pluginJobRegistry } from '#services/plugins/plugin_job_registry'
import { runPluginJobs } from '#services/plugins/plugin_job_runner'
import { createPluginStateService } from '#services/plugins/plugin_state_service'
import { systemOps } from '#services/system_operation_service'
import { truncateAllTables } from '../bootstrap.js'
import { FREE_TIER_REMOVALS, restoreFreeTier } from './helpers/free_tier.js'
import { mountPluginFixture, setPluginEnabled } from './helpers/plugin_fixtures.js'
import {
  BASE_URL,
  adminDb,
  createTenant,
  loginAndGetCookie,
} from './helpers/plugin_purchase_fixtures.js'

const GATED = 'tier-gated-fixture'
const UNGATED = 'tier-ungated-fixture'

function manifest(pluginId: string): PluginManifest {
  return {
    pluginId,
    packageName: `@plugins/${pluginId}`,
    version: '1.0.0',
    tier: 'B',
    requestedCapabilities: [
      { capability: 'app:routes', reason: 'Test' },
      { capability: 'app:jobs', reason: 'Test' },
    ],
  }
}

for (const pluginId of [GATED, UNGATED]) {
  await mountPluginFixture(manifest(pluginId), async ({ routes }) => {
    await routes.get('/config', (ctx) => {
      const { plugin, response } = ctx as unknown as HttpContext
      response.json({ config: plugin?.state?.config ?? null })
    })
  })
}

async function includeIn(tierSlug: string, pluginId = GATED): Promise<void> {
  const tier = await SubscriptionTier.findBySlugOrFail(tierSlug)
  await adminDb()
    .table('subscription_tier_plugins')
    .insert({ tier_id: tier.id, plugin_id: pluginId })
}

/** A tenant with an active subscription to this tier, or none */
async function tenantOn(tierSlug: string | null, values: object = {}): Promise<Tenant> {
  const { tenant } = await createTenant()
  if (tierSlug) {
    const tier = await SubscriptionTier.findBySlugOrFail(tierSlug)
    await adminDb()
      .table('subscriptions')
      .insert({
        tenant_id: tenant.id,
        tier_id: tier.id,
        status: 'active',
        starts_at: new Date(),
        created_at: new Date(),
        ...values,
      })
  }
  return tenant
}

async function changeTier(tenant: Tenant, tierSlug: string): Promise<void> {
  const tier = await SubscriptionTier.findBySlugOrFail(tierSlug)
  await adminDb().from('subscriptions').where('tenant_id', tenant.id).update({ tier_id: tier.id })
}

async function isEnabled(tenant: Tenant, pluginId = GATED): Promise<boolean> {
  return createPluginStateService(pluginId).isEnabledForTenant(tenant.id)
}

async function storedConfig(tenant: Tenant): Promise<unknown> {
  const row = await adminDb()
    .from('plugin_states')
    .where({ tenant_id: tenant.id, plugin_id: GATED })
    .first()
  return row?.config
}

test.group('Tier-gated plugins', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  group.teardown(() => {
    for (const pluginId of [GATED, UNGATED]) {
      hookRegistry.removeAllPluginHooks(pluginId)
      pluginJobRegistry.unregister(pluginId)
      pluginRegistry.unregister(pluginId)
    }
  })

  test('a plugin that only the top tier includes is enabled on that tier only', async ({
    assert,
  }) => {
    await includeIn('tier2')
    const tenants = [await tenantOn(null), await tenantOn('tier1'), await tenantOn('tier2')]

    assert.deepEqual(await Promise.all(tenants.map((tenant) => isEnabled(tenant))), [
      false,
      false,
      true,
    ])
  })

  test('a tier includes the plugins of the tiers below it', async ({ assert }) => {
    await includeIn('tier1')
    const tenants = [await tenantOn(null), await tenantOn('tier1'), await tenantOn('tier2')]

    assert.deepEqual(await Promise.all(tenants.map((tenant) => isEnabled(tenant))), [
      false,
      true,
      true,
    ])
  })

  test('a downgrade turns the plugin off and keeps its data, an upgrade turns it back on', async ({
    assert,
  }) => {
    await includeIn('tier2')
    const tenant = await tenantOn('tier2')
    await adminDb()
      .table('plugin_states')
      .insert({
        tenant_id: tenant.id,
        plugin_id: GATED,
        version: '1.0.0',
        enabled: false,
        config: { kept: true },
      })
    assert.isTrue(await isEnabled(tenant))

    await changeTier(tenant, 'tier1')
    assert.isFalse(await isEnabled(tenant))
    assert.deepEqual(await storedConfig(tenant), { kept: true })

    await changeTier(tenant, 'tier2')
    assert.isTrue(await isEnabled(tenant))
  })

  test('a manual enable does not open a plugin below the tier that includes it', async ({
    assert,
  }) => {
    await includeIn('tier2')
    const { tenant, owner } = await createTenant()
    await setPluginEnabled(tenant, GATED, true)
    const cookies = await loginAndGetCookie(owner.email)
    const send = (method: 'get' | 'post', path: string): request.Test =>
      request(BASE_URL)[method](path).set('Cookie', cookies).set('X-Tenant-ID', String(tenant.id))

    assert.isFalse(await isEnabled(tenant))
    const enable = await send('post', `/api/v1/plugins/${GATED}/enable`).expect(409)
    assert.equal(enable.body.error, 'PluginManagedByPlan')
    const route = await send('get', `/api/v1/apps/${GATED}/config`).expect(403)
    assert.equal(route.body.error, 'PluginDisabled')
    const status = await send('get', `/api/v1/plugins/${GATED}/status`).expect(200)
    assert.isFalse(status.body.data.enabled)
    assert.isTrue(status.body.data.managedByPlan)
  })

  test('a plugin that no tier includes is enabled by its state, on any tier', async ({
    assert,
  }) => {
    await includeIn('tier1')
    const tenant = await tenantOn('tier2')
    assert.isFalse(await isEnabled(tenant, UNGATED))

    await setPluginEnabled(tenant, UNGATED, true)
    assert.isTrue(await isEnabled(tenant, UNGATED))

    const free = await tenantOn(null)
    await setPluginEnabled(free, UNGATED, false)
    assert.isFalse(await isEnabled(free, UNGATED))
  })

  test('the tier that counts is the one of Tenant#getSubscriptionTier(): {name}')
    .with([
      { name: 'active subscription', values: {}, enabled: true },
      { name: 'cancelled subscription', values: { status: 'cancelled' }, enabled: false },
      {
        name: 'expired subscription',
        values: { expires_at: DateTime.now().minus({ days: 1 }).toJSDate() },
        enabled: false,
      },
      {
        name: 'renewal of a provider subscription in progress',
        values: {
          expires_at: DateTime.now().minus({ days: 1 }).toJSDate(),
          provider_name: 'stripe',
          provider_subscription_id: 'sub_renewing',
        },
        enabled: true,
      },
    ])
    .run(async ({ assert }, { values, enabled }) => {
      await includeIn('tier2')
      const tenant = await tenantOn('tier2', values)

      const tier = await systemOps.withSystemContext((trx) => tenant.getSubscriptionTier(trx))
      assert.equal(tier.slug === 'tier2', enabled)
      assert.equal(await isEnabled(tenant), enabled)
    })

  test('a tenant without a subscription gets the plugins of the free tier while it is active', async ({
    assert,
  }) => {
    await includeIn('free')
    const tenant = await tenantOn(null)
    assert.isTrue(await isEnabled(tenant))

    try {
      await FREE_TIER_REMOVALS.deactivated()
      assert.isFalse(await isEnabled(tenant))
    } finally {
      await restoreFreeTier()
    }
  })

  test('the request middleware follows the tier at once', async ({ assert }) => {
    await includeIn('tier2')
    const { tenant, owner } = await createTenant()
    const tier1 = await SubscriptionTier.findBySlugOrFail('tier1')
    await adminDb().table('subscriptions').insert({
      tenant_id: tenant.id,
      tier_id: tier1.id,
      status: 'active',
      starts_at: new Date(),
      created_at: new Date(),
    })
    const cookies = await loginAndGetCookie(owner.email)
    const getConfig = (pluginId: string): request.Test =>
      request(BASE_URL)
        .get(`/api/v1/apps/${pluginId}/config`)
        .set('Cookie', cookies)
        .set('X-Tenant-ID', String(tenant.id))

    await getConfig(GATED).expect(403)
    await getConfig(UNGATED).expect(403)

    await changeTier(tenant, 'tier2')
    const gated = await getConfig(GATED).expect(200)
    assert.deepEqual(gated.body, { config: null })

    await setPluginEnabled(tenant, UNGATED, true)
    await getConfig(UNGATED).expect(200)
  })

  test('hooks reach a plugin only for the tenants whose tier includes it', async ({ assert }) => {
    await includeIn('tier2')
    const tenants = [await tenantOn('tier1'), await tenantOn('tier2')]
    await setPluginEnabled(tenants[0], GATED, true)
    await setPluginEnabled(tenants[0], UNGATED, true)

    const allowed = await Promise.all(
      tenants.map(async ({ id }) => {
        const set = await allowEnabledPlugins({
          hookName: 'chat:escalated',
          tenantId: id,
          pluginIds: [GATED, UNGATED],
        })
        return [...set!].sort()
      })
    )

    assert.deepEqual(allowed, [[UNGATED], [GATED]])
  })

  test('jobs run for the tenants whose tier includes the plugin, with their config', async ({
    assert,
  }) => {
    await includeIn('tier2')
    const below = await tenantOn('tier1')
    await setPluginEnabled(below, GATED, true)
    await tenantOn(null)
    const withoutState = await tenantOn('tier2')
    const configured = await tenantOn('tier2')
    await adminDb()
      .table('plugin_states')
      .insert({
        tenant_id: configured.id,
        plugin_id: GATED,
        version: '1.0.0',
        enabled: false,
        config: { days: 3 },
      })
    const runs: object[] = []

    pluginJobRegistry.register(GATED, 'sweep', async (job) => {
      runs.push({ id: job.tenant.id, config: job.plugin.state?.config })
    })
    const [result] = await runPluginJobs(pluginJobRegistry.list({ pluginId: GATED }))

    assert.equal(result.status, 'completed')
    assert.sameDeepMembers(runs, [
      { id: withoutState.id, config: null },
      { id: configured.id, config: { days: 3 } },
    ])
  })

  test('tiers of the same level do not inherit from each other', async ({ assert }) => {
    const sameLevel = await SubscriptionTier.create({
      slug: 'tier2-alt',
      name: 'Tier 2 alt',
      level: 2,
    })
    try {
      await includeIn('tier2-alt')
      const onTier2 = await tenantOn('tier2')
      const onSameLevel = await tenantOn('tier2-alt')

      assert.isFalse(await isEnabled(onTier2))
      assert.isTrue(await isEnabled(onSameLevel))
    } finally {
      await adminDb().from('subscriptions').where('tier_id', sameLevel.id).delete()
      await sameLevel.delete()
    }
  })

  test('a deactivated tier still passes its plugins to the tiers above it', async ({ assert }) => {
    await includeIn('tier1')
    const tier1 = await SubscriptionTier.findBySlugOrFail('tier1')
    await tier1.merge({ isActive: false }).save()
    try {
      assert.isTrue(await isEnabled(await tenantOn('tier2')))
      assert.isFalse(await isEnabled(await tenantOn(null)))
    } finally {
      await tier1.merge({ isActive: true }).save()
    }
  })

  test('concurrent config updates of a plugin that the tier enables create one state', async ({
    assert,
  }) => {
    await includeIn('tier2')
    const { tenant, owner } = await createTenant()
    const tier2 = await SubscriptionTier.findBySlugOrFail('tier2')
    await adminDb().table('subscriptions').insert({
      tenant_id: tenant.id,
      tier_id: tier2.id,
      status: 'active',
      starts_at: new Date(),
      created_at: new Date(),
    })
    const cookies = await loginAndGetCookie(owner.email)
    const putConfig = (region: string): request.Test =>
      request(BASE_URL)
        .put(`/api/v1/plugins/${GATED}/config`)
        .set('Cookie', cookies)
        .set('X-Tenant-ID', String(tenant.id))
        .send({ region })

    const responses = await Promise.all([putConfig('eu'), putConfig('us')])

    assert.deepEqual(
      responses.map(({ status }) => status),
      [200, 200]
    )
    const rows = await adminDb()
      .from('plugin_states')
      .where({ tenant_id: tenant.id, plugin_id: GATED })
    assert.lengthOf(rows, 1)
    assert.isFalse(rows[0].enabled)
    assert.oneOf(rows[0].config.region, ['eu', 'us'])
  })
})
