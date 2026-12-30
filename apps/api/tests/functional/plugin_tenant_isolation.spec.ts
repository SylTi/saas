import { test } from '@japa/runner'
import request from 'supertest'
import type { HttpContext } from '@adonisjs/core/http'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DateTime } from 'luxon'
import {
  pluginRegistry,
  type PluginAuthTokensService,
  type PluginBillingService,
  type PluginHttpContext,
  type PluginManifest,
  type PluginStateService,
  type PluginTenantSubscriptionDTO,
} from '@saas/plugins-core'
import DiscountCode from '#models/discount_code'
import DiscountCodeUsage from '#models/discount_code_usage'
import LoginHistory from '#models/login_history'
import PaymentCustomer from '#models/payment_customer'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import type Tenant from '#models/tenant'
import TenantInvitation from '#models/tenant_invitation'
import type User from '#models/user'
import {
  purchaseHandlerRegistry,
  refundHandlerRegistry,
} from '#services/plugin_purchases/purchase_handler_registry'
import { runPluginJobs } from '#services/plugins/plugin_job_runner'
import { pluginJobRegistry } from '#services/plugins/plugin_job_registry'
import { resolveTenantSubscription } from '#services/tenant_subscription_resolver'
import { truncateAllTables } from '../bootstrap.js'
import { mountPluginFixture, setPluginEnabled } from './helpers/plugin_fixtures.js'
import {
  BASE_URL,
  adminDb,
  chargeRefundedEvent,
  checkoutSessionEvent,
  createStripePurchasePrice,
  createTenant,
  loginAndGetCookie,
  postStripeWebhook,
  uniqueId,
} from './helpers/plugin_purchase_fixtures.js'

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
    { capability: 'app:billing:read', reason: 'Test' },
    { capability: 'app:billing:purchase', reason: 'Test' },
  ],
}

type TenantFixture = { tenant: Tenant; owner: User }
type Probe = (tenantDb: TransactionClientContract, ctx?: PluginHttpContext) => Promise<void>

/** What the plugin does with the transaction it is given. Errors reach the test through run() */
let probe: Probe = async () => {}
let pluginState: PluginStateService
let billing: PluginBillingService
let authTokens: PluginAuthTokensService

await mountPluginFixture(manifest, async (context) => {
  pluginState = context.pluginState
  billing = context.billing
  authTokens = context.authTokens
  billing.onPurchaseCompleted((_purchase, { tenantDb }) =>
    probe(tenantDb as TransactionClientContract)
  )
  billing.onPurchaseRefunded((_refund, { tenantDb }) =>
    probe(tenantDb as TransactionClientContract)
  )
  await context.routes.post('/probe', async (ctx) => {
    await probe(ctx.tenantDb as TransactionClientContract, ctx)
    ;(ctx as unknown as HttpContext).response.noContent()
  })
  await context.routes.post(
    '/public/:tenantId/probe',
    async (ctx) => {
      await probe(ctx.tenantDb as TransactionClientContract, ctx)
      ;(ctx as unknown as HttpContext).response.noContent()
    },
    { public: true }
  )
  context.jobs.register('probe', (job) => probe(job.tenantDb as TransactionClientContract, job))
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

/**
 * What the plugin's own queries see while a core service it called is running: the actor of
 * the connection, and the tenants whose subscription is visible.
 */
async function observeDuring(
  tenantDb: TransactionClientContract,
  callCoreService: () => Promise<unknown>
): Promise<{ actors: string[]; tenantIds: number[] }> {
  const actors = new Set<string>()
  const tenantIds = new Set<number>()
  const observe = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) {
      const { rows } = await tenantDb.rawQuery(
        "SELECT tenant_id, current_setting('app.user_id') AS actor FROM subscriptions"
      )
      for (const row of rows) {
        actors.add(row.actor)
        tenantIds.add(row.tenant_id)
      }
    }
  }
  await Promise.all([callCoreService(), observe()])
  return { actors: [...actors], tenantIds: [...tenantIds] }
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
    purchaseHandlerRegistry.unregister(PLUGIN_ID)
    refundHandlerRegistry.unregister(PLUGIN_ID)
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

  async function requestPrivateRoute(): Promise<void> {
    const response = await request(BASE_URL)
      .post(`/api/v1/apps/${PLUGIN_ID}/probe`)
      .set('Cookie', await loginAndGetCookie(own.owner.email))
      .set('X-Tenant-ID', String(own.tenant.id))
    if (response.status !== 204) {
      throw new Error(`The private route answered ${response.status}`)
    }
  }

  async function sendWebhook(payload: string): Promise<void> {
    const response = await postStripeWebhook(payload)
    if (response.status !== 200) {
      throw new Error(`The webhook answered ${response.status}`)
    }
  }

  async function payPurchase(): Promise<string> {
    const price = await createStripePurchasePrice({
      pluginId: PLUGIN_ID,
      sku: 'credits',
      providerPriceId: `price_${uniqueId()}`,
      unitAmount: 1999,
    })
    const paymentIntentId = `pi_${uniqueId()}`
    await sendWebhook(
      checkoutSessionEvent({
        eventId: `evt_${uniqueId()}`,
        type: 'checkout.session.completed',
        sessionId: `cs_${uniqueId()}`,
        tenantId: own.tenant.id,
        priceId: price.id,
        buyerId: own.owner.id,
        paymentStatus: 'paid',
        paymentIntentId,
      })
    )
    return paymentIntentId
  }

  async function refundPurchase(paymentIntentId: string): Promise<void> {
    await sendWebhook(
      chargeRefundedEvent({
        eventId: `evt_${uniqueId()}`,
        chargeId: `ch_${uniqueId()}`,
        paymentIntentId,
        amount: 1999,
        amountRefunded: 1999,
      })
    )
  }

  async function runJob(): Promise<void> {
    const [{ status }] = await runPluginJobs(pluginJobRegistry.list({ pluginId: PLUGIN_ID }))
    if (status !== 'completed') {
      throw new Error(`The job ended as ${status}`)
    }
  }

  /** Run the plugin code through its entry point, and rethrow what it throws */
  async function run(entryPoint: string, callback: Probe): Promise<void> {
    // The purchase to refund must not run the callback
    probe = async () => {}
    const paidPurchase = entryPoint === 'refund handler' ? await payPurchase() : ''
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    promise.catch(() => {})
    probe = async (tenantDb, ctx) => {
      try {
        await callback(tenantDb, ctx)
        resolve()
      } catch (error) {
        reject(error)
        throw error
      }
    }
    const entryPoints: Record<string, () => Promise<unknown>> = {
      'public route': requestPublicRoute,
      'private route': requestPrivateRoute,
      'job': runJob,
      'purchase handler': payPurchase,
      'refund handler': () => refundPurchase(paidPurchase),
    }
    const entry = entryPoints[entryPoint]()
    // An entry point that never reaches the plugin must fail, not hang
    await Promise.race([promise, entry.then(() => promise)])
    await entry
  }

  test('a {entryPoint} cannot reach another tenant in {table}')
    .with(
      ['public route', 'job', 'purchase handler', 'refund handler'].flatMap((entryPoint) =>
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

  test('reading the plan from a {$self} leaves its parallel queries in their tenant')
    .with(['public route', 'job'])
    .run(async ({ assert }, entryPoint) => {
      let plan = ''

      await run(entryPoint, async (tenantDb) => {
        await useRuntimeRole(tenantDb)
        const seen = await observeDuring(tenantDb, async () => {
          const { tier, subscription } = await resolveTenantSubscription(own.tenant.id)
          plan = `${tier.slug} of tenant ${subscription?.tenantId}`
        })

        assert.deepEqual(seen, { actors: [''], tenantIds: [own.tenant.id] })
      })

      assert.equal(plan, `free of tenant ${own.tenant.id}`)
    })

  test('billing.getSubscription() from a {$self} reads the plan of its own tenant only')
    .with(['public route', 'job'])
    .run(async ({ assert }, entryPoint) => {
      const expiresAt = DateTime.now().plus({ days: 30 }).startOf('second')
      await adminDb()
        .from('subscriptions')
        .where('tenant_id', own.tenant.id)
        .update({ expires_at: expiresAt.toJSDate() })
      await adminDb()
        .from('subscriptions')
        .where('tenant_id', other.tenant.id)
        .update({ expires_at: expiresAt.plus({ days: 30 }).toJSDate() })
      let plan: PluginTenantSubscriptionDTO | null = null

      await run(entryPoint, async (tenantDb, ctx) => {
        await useRuntimeRole(tenantDb)
        plan = await billing.getSubscription(ctx!)
      })

      assert.equal(plan!.source, 'subscription')
      assert.equal(DateTime.fromISO(plan!.expiresAt!).toMillis(), expiresAt.toMillis())
    })

  test('billing.getSubscription() refuses a hand-built context naming another tenant', async ({
    assert,
  }) => {
    let code: unknown = null

    await run('public route', async () => {
      const forged: PluginHttpContext = {
        plugin: { id: PLUGIN_ID, tenantId: other.tenant.id, grantedCapabilities: [] },
      }
      code = await billing.getSubscription(forged).catch((error) => error.code)
    })

    assert.equal(code, 'E_BILLING_UNTRUSTED_CONTEXT')
  })

  test('{service} on a private route leaves its parallel queries to the signed-in user')
    .with([
      {
        service: 'billing.getSubscription()',
        call: async (ctx: PluginHttpContext) => billing.getSubscription(ctx),
        expected: { source: 'subscription' },
      },
      {
        service: 'authTokens.validateToken()',
        call: async (ctx: PluginHttpContext, tokenValue: string) =>
          authTokens.validateToken(ctx, { tokenValue }),
        expected: { valid: true },
      },
    ])
    .run(async ({ assert }, { call, expected }) => {
      let result: object = {}

      await run('private route', async (tenantDb, ctx) => {
        await useRuntimeRole(tenantDb)
        const { tokenValue } = await authTokens.createToken(ctx!, {
          kind: 'integration',
          name: 'Probe',
          scopes: ['probe:read'],
        })
        const seen = await observeDuring(tenantDb, async () => {
          result = await call(ctx!, tokenValue)
        })

        assert.deepEqual(seen, { actors: [String(own.owner.id)], tenantIds: [own.tenant.id] })
      })

      assert.containSubset(result, expected)
    })
})
