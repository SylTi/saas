import { test } from '@japa/runner'
import request from 'supertest'
import type { HttpContext } from '@adonisjs/core/http'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DateTime } from 'luxon'
import { pluginRegistry, type PluginManifest, type PluginStateService } from '@saas/plugins-core'
import DiscountCode from '#models/discount_code'
import DiscountCodeUsage from '#models/discount_code_usage'
import LoginHistory from '#models/login_history'
import PaymentCustomer from '#models/payment_customer'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import type Tenant from '#models/tenant'
import TenantInvitation from '#models/tenant_invitation'
import type User from '#models/user'
import { runPluginJobs } from '#services/plugins/plugin_job_runner'
import { pluginJobRegistry } from '#services/plugins/plugin_job_registry'
import { truncateAllTables } from '../bootstrap.js'
import { mountPluginFixture, setPluginEnabled } from './helpers/plugin_fixtures.js'
import { BASE_URL, adminDb, createTenant, uniqueId } from './helpers/plugin_purchase_fixtures.js'

const PLUGIN_ID = 'isolation-demo'
const RLS_VIOLATION = /violates row-level security policy/

const manifest: PluginManifest = {
  pluginId: PLUGIN_ID,
  packageName: `@plugins/${PLUGIN_ID}`,
  version: '1.0.0',
  tier: 'B',
  requestedCapabilities: [
    { capability: 'app:routes', reason: 'Test' },
    { capability: 'app:db:write', reason: 'Test' },
    { capability: 'app:jobs', reason: 'Test' },
  ],
}

type TenantFixture = { tenant: Tenant; owner: User }
type Probe = (tenantDb: TransactionClientContract) => Promise<void>

/** What the plugin does with the transaction it is given. Errors reach the test through run() */
let probe: Probe = async () => {}
let pluginState: PluginStateService

await mountPluginFixture(manifest, async (context) => {
  pluginState = context.pluginState
  await context.routes.post(
    '/public/:tenantId/probe',
    async (ctx) => {
      await probe(ctx.tenantDb as TransactionClientContract)
      ;(ctx as unknown as HttpContext).response.noContent()
    },
    { public: true }
  )
  context.jobs.register('probe', (job) => probe(job.tenantDb as TransactionClientContract))
})

/** Core tables whose policies give the system identity access to every tenant */
const CORE_TABLES = {
  tenants: ({ tenant }: TenantFixture) => ({ id: tenant.id }),
  tenant_memberships: ({ tenant }: TenantFixture) => ({ tenant_id: tenant.id }),
  tenant_invitations: ({ tenant }: TenantFixture) => ({ tenant_id: tenant.id }),
  subscriptions: ({ tenant }: TenantFixture) => ({ tenant_id: tenant.id }),
  payment_customers: ({ tenant }: TenantFixture) => ({ tenant_id: tenant.id }),
  discount_code_usages: ({ tenant }: TenantFixture) => ({ tenant_id: tenant.id }),
  login_history: ({ owner }: TenantFixture) => ({ user_id: owner.id }),
}

async function createTenantWithRecords(): Promise<TenantFixture> {
  const fixture = await createTenant()
  const { tenant, owner } = fixture
  const tier = await SubscriptionTier.findByOrFail('slug', 'free')
  const discountCode = await DiscountCode.create({
    code: `CODE-${uniqueId()}`,
    discountType: 'percent',
    discountValue: 10,
    isActive: true,
  })
  await TenantInvitation.create({
    tenantId: tenant.id,
    invitedById: owner.id,
    email: `invitee-${uniqueId()}@example.com`,
    token: uniqueId(),
    status: 'pending',
    role: 'member',
    expiresAt: DateTime.now().plus({ days: 1 }),
  })
  await Subscription.create({
    tenantId: tenant.id,
    tierId: tier.id,
    status: 'active',
    startsAt: DateTime.now(),
  })
  await PaymentCustomer.create({
    tenantId: tenant.id,
    provider: 'stripe',
    providerCustomerId: uniqueId(),
  })
  await DiscountCodeUsage.create({
    tenantId: tenant.id,
    userId: owner.id,
    discountCodeId: discountCode.id,
    usedAt: DateTime.now(),
  })
  await LoginHistory.create({
    userId: owner.id,
    tenantId: tenant.id,
    loginMethod: 'password',
    success: true,
  })
  return fixture
}

/** The tests may connect as a superuser, which bypasses RLS: production connects as this role */
async function useRuntimeRole(tenantDb: TransactionClientContract): Promise<void> {
  await tenantDb.rawQuery('SET LOCAL ROLE app_user')
}

test.group('Plugin work without a user stays in its tenant', (group) => {
  let own: TenantFixture
  let other: TenantFixture

  group.each.setup(async () => {
    await truncateAllTables()
    own = await createTenantWithRecords()
    other = await createTenantWithRecords()
    await setPluginEnabled(own.tenant, PLUGIN_ID, true)
  })

  group.teardown(() => {
    pluginJobRegistry.unregister(PLUGIN_ID)
    pluginRegistry.unregister(PLUGIN_ID)
  })

  async function requestPublicRoute(): Promise<void> {
    const response = await request(BASE_URL).post(
      `/api/v1/apps/${PLUGIN_ID}/public/${own.tenant.id}/probe`
    )
    if (response.status !== 204) {
      throw new Error(`The public route answered ${response.status}`)
    }
  }

  async function runJob(): Promise<void> {
    const [{ status }] = await runPluginJobs(pluginJobRegistry.list({ pluginId: PLUGIN_ID }))
    if (status !== 'completed') {
      throw new Error(`The job ended as ${status}`)
    }
  }

  /** Run the plugin code through its entry point, and rethrow what it throws */
  async function run(entryPoint: string, callback: Probe): Promise<void> {
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    promise.catch(() => {})
    probe = async (tenantDb) => {
      try {
        await callback(tenantDb)
        resolve()
      } catch (error) {
        reject(error)
        throw error
      }
    }
    const entry = entryPoint === 'public route' ? requestPublicRoute() : runJob()
    // An entry point that never reaches the plugin must fail, not hang
    await Promise.race([promise, entry.then(() => promise)])
    await entry
  }

  test('a {entryPoint} cannot reach another tenant in {table}')
    .with(
      ['public route', 'job'].flatMap((entryPoint) =>
        Object.entries(CORE_TABLES).map(([table, ownedBy]) => ({ entryPoint, table, ownedBy }))
      )
    )
    .run(async ({ assert }, { entryPoint, table, ownedBy }) => {
      const target = ownedBy(other)
      const [column] = Object.keys(target)
      const row = await adminDb().from(table).where(target).firstOrFail()

      await run(entryPoint, async (tenantDb) => {
        await useRuntimeRole(tenantDb)
        const visible = await tenantDb.from(table).where(target)
        const updated = await tenantDb.rawQuery(`UPDATE ${table} SET ${column} = ${column}`)
        const deleted = await tenantDb.from(table).where(target).delete()

        assert.lengthOf(visible, 0)
        assert.isAtMost(updated.rowCount, 1)
        assert.equal(Number(deleted), 0)
        await assert.rejects(
          () =>
            tenantDb.transaction((savepoint) =>
              savepoint.rawQuery(
                `INSERT INTO ${table} SELECT * FROM jsonb_populate_record(NULL::${table}, ?::jsonb)`,
                [JSON.stringify(row)]
              )
            ),
          RLS_VIOLATION
        )
      })

      assert.deepEqual(await adminDb().from(table).where(target), [row])
    })

  test('a {$self} still reaches the members and the name of its tenant')
    .with(['public route', 'job'])
    .run(async ({ assert }, entryPoint) => {
      await run(entryPoint, async (tenantDb) => {
        await useRuntimeRole(tenantDb)
        const members = await tenantDb.from('tenant_memberships').select('user_id')
        const { rows } = await tenantDb.rawQuery('SELECT name FROM app_get_tenant_public(?)', [
          own.tenant.id,
        ])

        assert.deepEqual(members, [{ user_id: own.owner.id }])
        assert.deepEqual(rows, [{ name: own.tenant.name }])
      })
    })

  test('asking about another tenant from a {$self} leaves its queries alone')
    .with(['public route', 'job'])
    .run(async ({ assert }, entryPoint) => {
      await setPluginEnabled(other.tenant, PLUGIN_ID, true)
      const tenants = new Set<string>()
      let enabled = false

      await run(entryPoint, async (tenantDb) => {
        const { rows: before } = await tenantDb.rawQuery(
          "SELECT current_setting('app.tenant_id') AS tenant"
        )
        const asked = Number(before[0].tenant) === own.tenant.id ? other : own
        const [answer] = await Promise.all([
          pluginState.isEnabledForTenant(asked.tenant.id),
          (async () => {
            for (let i = 0; i < 20; i++) {
              const { rows } = await tenantDb.rawQuery(
                "SELECT current_setting('app.tenant_id') AS tenant"
              )
              tenants.add(rows[0].tenant === before[0].tenant ? 'own' : 'other')
            }
          })(),
        ])
        enabled = answer
      })

      assert.isTrue(enabled)
      assert.deepEqual([...tenants], ['own'])
    })
})
