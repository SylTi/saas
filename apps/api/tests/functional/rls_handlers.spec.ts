import { test } from '@japa/runner'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { designRegistry, type NavContext } from '@saas/plugins-core'
import { resolvePluginTestSeedersSync } from '@saas/config/plugins/migrations'
import DashboardController from '#controllers/dashboard_controller'
import NavigationController from '#controllers/navigation_controller'
import type Tenant from '#models/tenant'
import type User from '#models/user'
import { runPluginTestSeeders } from '#services/plugins/plugin_test_seed_service'
import { systemOps } from '#services/system_operation_service'
import { runInRlsTransaction } from '#utils/rls_transaction'
import { truncateAllTables } from '../bootstrap.js'
import {
  adminDb,
  createTenant as createTenantRows,
  uniqueId,
} from './helpers/plugin_purchase_fixtures.js'

/** Created by infra/postgres/init-test-db.sql, granted by app.grant_runtime_role() */
const RUNTIME_ROLE = 'app_user'

/**
 * Run a handler as the restricted role, whatever role the tests connect as, with the context
 * auth_context_middleware sets: the user, and no tenant.
 */
async function asSignedInUser<T>(
  user: User,
  callback: (authDb: TransactionClientContract) => Promise<T>
): Promise<T> {
  return runInRlsTransaction(async (trx) => {
    await trx.rawQuery(`SET LOCAL ROLE ${RUNTIME_ROLE}`)
    await trx.rawQuery("SELECT set_config('app.user_id', ?, true)", [String(user.id)])
  }, callback)
}

/** In system context, so that it also works when the tests connect as the restricted role */
function createTenant(): Promise<{ tenant: Tenant; owner: User }> {
  return systemOps.withSystemContext(() => createTenantRows())
}

/** Owner whose current tenant has an active subscription to the given tier. */
async function createSubscribedOwner(tierSlug: string): Promise<User> {
  const { tenant, owner } = await createTenant()
  const tier = await adminDb().from('subscription_tiers').where('slug', tierSlug).firstOrFail()
  await adminDb().table('subscriptions').insert({
    tenant_id: tenant.id,
    tier_id: tier.id,
    status: 'active',
    starts_at: new Date(),
    created_at: new Date(),
  })
  owner.currentTenantId = tenant.id
  await owner.save()
  return owner
}

test.group('Request handlers under the runtime role', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.setup(async () => {
    await truncateAllTables()
    return () => sandbox.restore()
  })

  test('navigation gets the tier of the current tenant', async ({ assert }) => {
    await createSubscribedOwner('tier1')
    const owner = await createSubscribedOwner('tier2')
    const navContexts: NavContext[] = []
    sandbox.stub(designRegistry, 'has').returns(true)
    sandbox.stub(designRegistry, 'get').returns({
      designId: 'test-design',
      displayName: 'Test design',
      appTokens: () => ({ cssVars: {} }),
      AppShell: () => null,
      navBaseline: (context) => {
        navContexts.push(context)
        return { main: [], admin: [], userMenu: [] }
      },
    })
    const ok = sandbox.stub()

    await asSignedInUser(owner, (authDb) =>
      new NavigationController().model({
        auth: { user: owner },
        authDb,
        response: { ok },
      } as unknown as HttpContext)
    )

    assert.isTrue(ok.calledOnce)
    assert.lengthOf(navContexts, 1)
    assert.equal(navContexts[0].tenantId, String(owner.currentTenantId))
    assert.equal(navContexts[0].tierLevel, 2)
    assert.isFalse(navContexts[0].hasMultipleTenants)
  })

  test('dashboard stats get the tier and the logins of the user', async ({ assert }) => {
    await createSubscribedOwner('tier1')
    const owner = await createSubscribedOwner('tier2')
    await adminDb().table('login_history').insert({
      user_id: owner.id,
      login_method: 'password',
      success: true,
      created_at: DateTime.now().toSQL(),
    })
    const json = sandbox.stub()

    await asSignedInUser(owner, () =>
      new DashboardController().getUserStats({
        auth: { user: owner },
        response: { json },
      } as unknown as HttpContext)
    )

    assert.isTrue(json.calledOnce)
    const { data } = json.firstCall.args[0]
    assert.equal(data.subscriptionTier, 'tier2')
    assert.equal(data.totalLogins, 1)
    assert.lengthOf(data.recentActivity, 1)
  })
})

test.group('Notes test seeder under the runtime role', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.setup(async () => {
    await truncateAllTables()
    return () => sandbox.restore()
  })

  test('credits every tenant with an unrefunded purchase', async ({ assert }) => {
    const { tenant: first } = await createTenant()
    const { tenant: second } = await createTenant()
    const { tenant: refunded } = await createTenant()
    const purchase = (tenantId: number, refundedAmount = 0): Record<string, unknown> => ({
      tenant_id: tenantId,
      plugin_id: 'notes',
      sku: 'notes-credits-100',
      provider: 'stripe',
      provider_payment_id: `cs_${uniqueId()}`,
      refunded_amount: refundedAmount,
    })
    await adminDb()
      .table('plugin_purchases')
      .multiInsert([
        purchase(first.id),
        purchase(first.id),
        purchase(second.id),
        purchase(refunded.id, 1999),
      ])
    const seeders = resolvePluginTestSeedersSync().filter((seeder) => seeder.pluginId === 'notes')
    assert.lengthOf(seeders, 1)

    // Real transaction, switched to the restricted role before the seeder uses it
    const openTransaction = db.transaction.bind(db) as (
      callback: (trx: TransactionClientContract) => Promise<unknown>
    ) => Promise<unknown>
    const transaction = sandbox.stub(db, 'transaction').callsFake(((
      callback: (trx: TransactionClientContract) => Promise<unknown>
    ) =>
      openTransaction(async (trx) => {
        await trx.rawQuery(`SET LOCAL ROLE ${RUNTIME_ROLE}`)
        return callback(trx)
      })) as unknown as typeof db.transaction)
    sandbox.stub(console, 'log')

    // Run twice: the balance is set, not added to
    await runPluginTestSeeders(seeders, console)
    await runPluginTestSeeders(seeders, console)

    assert.isTrue(transaction.calledTwice)
    const balances = await adminDb()
      .from('plugin_notes_credit_balances')
      .select('tenant_id', 'balance')
      .orderBy('tenant_id')
    assert.deepEqual(balances, [
      { tenant_id: first.id, balance: 200 },
      { tenant_id: second.id, balance: 100 },
    ])
  })
})
