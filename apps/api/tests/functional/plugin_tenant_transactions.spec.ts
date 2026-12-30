import { test } from '@japa/runner'
import request from 'supertest'
import type { HttpContext } from '@adonisjs/core/http'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DateTime } from 'luxon'
import {
  PluginTenantDisabledError,
  hookRegistry,
  pluginRegistry,
  type PluginBillingService,
  type PluginManifest,
  type PluginPlatformDb,
} from '@saas/plugins-core'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import type Tenant from '#models/tenant'
import { truncateAllTables } from '../bootstrap.js'
import { mountPluginFixture, setPluginEnabled } from './helpers/plugin_fixtures.js'
import { BASE_URL, adminDb, createTenant } from './helpers/plugin_purchase_fixtures.js'

const PLUGIN_ID = 'tenant-tx-demo'
const TABLE = `plugin_${PLUGIN_ID}_items`

const manifest: PluginManifest = {
  pluginId: PLUGIN_ID,
  packageName: `@plugins/${PLUGIN_ID}`,
  version: '1.0.0',
  tier: 'C',
  requestedCapabilities: [
    { capability: 'app:routes', reason: 'Test' },
    { capability: 'app:db:write', reason: 'Test' },
    { capability: 'core:db:platform', reason: 'Test' },
    { capability: 'app:billing:read', reason: 'Test' },
  ],
  tables: [{ name: TABLE, hasTenantId: true }],
}

/** The tests may connect as a superuser, which bypasses RLS: production connects as this role */
async function useRuntimeRole(trx: unknown): Promise<void> {
  await (trx as TransactionClientContract).rawQuery('SET LOCAL ROLE app_user')
}

// Created like a plugin migration would, before the routes exist
await adminDb().rawQuery('DROP TABLE IF EXISTS ??', [TABLE])
await adminDb().rawQuery(
  'CREATE TABLE ?? (id serial PRIMARY KEY, tenant_id integer NOT NULL REFERENCES tenants(id) ON DELETE CASCADE, label text NOT NULL)',
  [TABLE]
)
await adminDb().rawQuery('SELECT app.apply_tenant_rls(to_regclass(quote_ident(?)))', [TABLE])

let platform!: PluginPlatformDb
let billing!: PluginBillingService
const audited: unknown[] = []

await mountPluginFixture(manifest, async (context) => {
  const { routes, platformDb, audit } = context
  platform = platformDb!
  billing = context.billing!

  // A tenantless route that finds its tenant in the request, like an OAuth token endpoint
  await routes.post(
    '/public/items',
    async (ctx) => {
      const { tenantId, label, fail } = (ctx as unknown as HttpContext).request.body()
      try {
        const labels = await platform.tenantTransaction(tenantId, async (tenantDb, txCtx) => {
          const trx = tenantDb as TransactionClientContract
          await useRuntimeRole(trx)
          await trx.rawQuery('INSERT INTO ?? (tenant_id, label) VALUES (?, ?)', [
            TABLE,
            tenantId,
            label,
          ])
          await audit.record(txCtx, { action: 'item.created', resourceType: 'item' })
          if (fail) throw new Error('rolled back')
          const { rows } = await trx.rawQuery('SELECT label FROM ?? ORDER BY id', [TABLE])
          return rows.map((row: { label: string }) => row.label)
        })
        ;(ctx as unknown as HttpContext).response.created({ labels })
      } catch (error) {
        const code = error instanceof PluginTenantDisabledError ? error.code : String(error)
        ;(ctx as unknown as HttpContext).response.forbidden({ error: code })
      }
    },
    { public: true, tenantless: true }
  )

  await routes.post(
    '/public/plan',
    async (ctx) => {
      const { tenantId } = (ctx as unknown as HttpContext).request.body()
      const plan = await platform.tenantTransaction(tenantId, (_tenantDb, txCtx) =>
        billing.getSubscription(txCtx)
      )
      ;(ctx as unknown as HttpContext).response.ok({ plan })
    },
    { public: true, tenantless: true }
  )
  await routes.post(
    '/public/plan-without-tenant',
    async (ctx) => {
      const plan = await billing.getSubscription(ctx)
      ;(ctx as unknown as HttpContext).response.ok({ plan })
    },
    { public: true, tenantless: true }
  )
})

test.group('Tier C tenant transactions', (group) => {
  let tenant: Tenant
  let other: Tenant
  let removeListener: () => void

  group.each.setup(async () => {
    await truncateAllTables()
    await adminDb().rawQuery('TRUNCATE ??', [TABLE])
    ;({ tenant } = await createTenant())
    ;({ tenant: other } = await createTenant())
    await setPluginEnabled(tenant, PLUGIN_ID, true)
    await setPluginEnabled(other, PLUGIN_ID, true)
    audited.length = 0
    removeListener = hookRegistry.addAction('audit:record', '__core__', (event) => {
      audited.push(event)
    })
    return () => removeListener()
  })

  group.teardown(async () => {
    pluginRegistry.unregister(PLUGIN_ID)
    await adminDb().rawQuery('DROP TABLE IF EXISTS ??', [TABLE])
  })

  function post(body: Record<string, unknown>): request.Test {
    return request(BASE_URL).post(`/api/v1/apps/${PLUGIN_ID}/public/items`).send(body)
  }

  test('a tenantless route writes and reads the rows of the tenant it names only', async ({
    assert,
  }) => {
    await adminDb().table(TABLE).insert({ tenant_id: other.id, label: 'other' })

    const response = await post({ tenantId: tenant.id, label: 'mine' }).expect(201)

    assert.deepEqual(response.body.labels, ['mine'])
    const rows = await adminDb().from(TABLE).where('tenant_id', tenant.id).select('label')
    assert.deepEqual(rows, [{ label: 'mine' }])
  })

  test('its context records audit events for that tenant', async ({ assert }) => {
    await post({ tenantId: tenant.id, label: 'mine' }).expect(201)

    assert.lengthOf(audited, 1)
    assert.include(audited[0] as object, { tenantId: tenant.id })
  })

  test('the work is rolled back when the callback throws', async ({ assert }) => {
    await post({ tenantId: tenant.id, label: 'lost', fail: true }).expect(403)

    assert.lengthOf(await adminDb().from(TABLE).select('id'), 0)
  })

  test('a tenant that did not enable the plugin, or does not exist, is refused', async ({
    assert,
  }) => {
    await adminDb()
      .from('plugin_states')
      .where({ tenant_id: other.id, plugin_id: PLUGIN_ID })
      .update({ enabled: false })

    for (const tenantId of [other.id, 999_999, 0]) {
      const response = await post({ tenantId, label: 'x' }).expect(403)
      assert.equal(response.body.error, 'E_PLUGIN_TENANT_DISABLED', String(tenantId))
    }
    assert.lengthOf(await adminDb().from(TABLE).select('id'), 0)
  })

  test('billing.getSubscription() reads the plan of the transaction tenant only', async ({
    assert,
  }) => {
    const tier = await SubscriptionTier.findByOrFail('slug', 'tier2')
    const expiresAt = DateTime.now().plus({ days: 30 }).startOf('second')
    await Subscription.createForTenant(tenant.id, tier.id, expiresAt)
    await Subscription.createForTenant(other.id, tier.id, expiresAt.plus({ days: 30 }))

    const response = await request(BASE_URL)
      .post(`/api/v1/apps/${PLUGIN_ID}/public/plan`)
      .send({ tenantId: tenant.id })
      .expect(200)

    assert.equal(response.body.plan.tier.slug, 'tier2')
    assert.equal(response.body.plan.source, 'subscription')
    assert.equal(DateTime.fromISO(response.body.plan.expiresAt).toMillis(), expiresAt.toMillis())
  })

  test('billing.getSubscription() refuses the context of a tenantless route', async ({
    assert,
  }) => {
    const response = await request(BASE_URL)
      .post(`/api/v1/apps/${PLUGIN_ID}/public/plan-without-tenant`)
      .expect(403)

    assert.equal(response.body.error, 'E_BILLING_UNTRUSTED_CONTEXT')
  })
})
