import { test } from '@japa/runner'
import request from 'supertest'
import db from '@adonisjs/lucid/services/db'
import type { HttpContext } from '@adonisjs/core/http'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import {
  pluginRegistry,
  type PluginManifest,
  type PluginPlatformDb,
  type ServerPluginContext,
} from '@saas/plugins-core'
import Tenant from '#models/tenant'
import TenantMembership from '#models/tenant_membership'
import User from '#models/user'
import { runPluginJobs } from '#services/plugins/plugin_job_runner'
import { pluginJobRegistry } from '#services/plugins/plugin_job_registry'
import { findUnscopedPluginTables } from '#services/plugins/plugin_table_checker'
import { truncateAllTables } from '../bootstrap.js'
import { mountPluginFixture, setPluginEnabled } from './helpers/plugin_fixtures.js'
import {
  BASE_URL,
  adminDb,
  loginAndGetCookie,
  uniqueId,
} from './helpers/plugin_purchase_fixtures.js'

const PLUGIN_ID = 'platform-demo'
const TABLE = 'plugin_platform-demo_leads'
const RLS_VIOLATION = /violates row-level security policy/

const manifest: PluginManifest = {
  pluginId: PLUGIN_ID,
  packageName: `@plugins/${PLUGIN_ID}`,
  version: '1.0.0',
  tier: 'C',
  requestedCapabilities: [
    { capability: 'app:routes', reason: 'Test' },
    { capability: 'app:db:write', reason: 'Test' },
    { capability: 'app:jobs', reason: 'Test' },
    { capability: 'core:db:platform', reason: 'Test' },
  ],
  tables: [{ name: TABLE, scope: 'platform' }],
}

/** The tests may connect as a superuser, which bypasses RLS: production connects as this role */
async function useRuntimeRole(trx: unknown): Promise<void> {
  await (trx as TransactionClientContract).rawQuery('SET LOCAL ROLE app_user')
}

async function selectEmails(trx: unknown): Promise<string[]> {
  const { rows } = await (trx as TransactionClientContract).rawQuery(
    'SELECT email FROM ?? ORDER BY id',
    [TABLE]
  )
  return rows.map((row: { email: string }) => row.email)
}

function insertLead(trx: unknown, email: string): Promise<unknown> {
  return (trx as TransactionClientContract).rawQuery('INSERT INTO ?? (email) VALUES (?)', [
    TABLE,
    email,
  ])
}

function respond(ctx: unknown): HttpContext['response'] {
  return (ctx as HttpContext).response
}

// Created like a plugin migration would, before the routes exist
await adminDb().rawQuery('DROP TABLE IF EXISTS ??', [TABLE])
await adminDb().rawQuery('CREATE TABLE ?? (id serial PRIMARY KEY, email text NOT NULL)', [TABLE])
await adminDb().rawQuery('SELECT app.apply_platform_rls(to_regclass(quote_ident(?)), ?)', [
  TABLE,
  PLUGIN_ID,
])

await mountPluginFixture(manifest, async ({ routes, jobs, platformDb }: ServerPluginContext) => {
  const platform = platformDb as PluginPlatformDb

  await routes.post(
    '/public/leads',
    async (ctx) => {
      const { email } = (ctx as unknown as HttpContext).request.body()
      await platform.transaction(async (trx) => {
        await useRuntimeRole(trx)
        await insertLead(trx, email)
      })
      respond(ctx).created({ email })
    },
    { public: true, tenantless: true }
  )

  await routes.get(
    '/public/leads',
    async (ctx) => {
      const emails = await platform.transaction(async (trx) => {
        await useRuntimeRole(trx)
        return selectEmails(trx)
      })
      respond(ctx).json({ emails })
    },
    { public: true, tenantless: true }
  )

  // What the tenant request transaction of the plugin reaches
  await routes.post('/tenant-probe', async (ctx) => {
    const tenantDb = ctx.tenantDb as TransactionClientContract
    await useRuntimeRole(tenantDb)
    const emails = await selectEmails(tenantDb)
    let insertError = ''
    try {
      await tenantDb.transaction((savepoint) => insertLead(savepoint, 'tenant@example.com'))
    } catch (error) {
      insertError = error instanceof Error ? error.message : String(error)
    }
    respond(ctx).json({ emails, insertError })
  })

  jobs.register('collect', (job) =>
    platform.transaction(async (trx) => {
      await useRuntimeRole(trx)
      await insertLead(trx, `job-${job.tenant.id}@example.com`)
    })
  )
})

let platformDbWithoutCapability: PluginPlatformDb | null | undefined
await mountPluginFixture(
  {
    ...manifest,
    pluginId: 'platform-none',
    packageName: '@plugins/platform-none',
    requestedCapabilities: manifest.requestedCapabilities.filter(
      ({ capability }) => capability !== 'core:db:platform'
    ),
    tables: [],
  },
  ({ platformDb }) => {
    platformDbWithoutCapability = platformDb
  }
)

// The main-app has the same platform tables as a Tier C plugin
const MAIN_APP_ID = 'platform-main'
const MAIN_APP_TABLE = 'plugin_platform-main_results'
await adminDb().rawQuery('DROP TABLE IF EXISTS ??', [MAIN_APP_TABLE])
await adminDb().rawQuery('CREATE TABLE ?? (id serial PRIMARY KEY, email text NOT NULL)', [
  MAIN_APP_TABLE,
])
await adminDb().rawQuery('SELECT app.apply_platform_rls(to_regclass(quote_ident(?)), ?)', [
  MAIN_APP_TABLE,
  MAIN_APP_ID,
])
let mainAppPlatformDb: PluginPlatformDb | null | undefined
let mainAppCore: ServerPluginContext['core'] | undefined
await mountPluginFixture(
  {
    pluginId: MAIN_APP_ID,
    packageName: `@plugins/${MAIN_APP_ID}`,
    version: '1.0.0',
    tier: 'main-app',
    requestedCapabilities: [
      { capability: 'ui:design:global', reason: 'Test' },
      { capability: 'app:routes', reason: 'Test' },
      { capability: 'core:db:platform', reason: 'Test' },
      { capability: 'core:service:notifications:send', reason: 'Test' },
    ],
    tables: [{ name: MAIN_APP_TABLE, scope: 'platform' }],
  },
  ({ platformDb, core }) => {
    mainAppPlatformDb = platformDb
    mainAppCore = core
  },
  ['core:service:notifications:send']
)

/** As the owner of the tables, so that it also works when the API connects as the runtime role */
async function createTenant(): Promise<{ tenant: Tenant; owner: User }> {
  return adminDb().transaction(async (client) => {
    const owner = await User.create(
      {
        email: `user-${uniqueId()}@example.com`,
        password: 'password123',
        role: 'user',
        emailVerified: true,
      },
      { client }
    )
    const tenant = await Tenant.create(
      { name: 'Tenant', slug: `tenant-${uniqueId()}`, ownerId: owner.id, type: 'team' },
      { client }
    )
    await TenantMembership.create(
      { userId: owner.id, tenantId: tenant.id, role: 'owner' },
      { client }
    )
    return { tenant, owner }
  })
}

async function tableEmails(): Promise<string[]> {
  const rows = await adminDb().from(TABLE).select('email').orderBy('id')
  return rows.map((row) => row.email)
}

test.group('Tier C platform tables', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
    await adminDb().rawQuery('TRUNCATE ??', [TABLE])
  })

  group.teardown(async () => {
    pluginJobRegistry.unregister(PLUGIN_ID)
    pluginRegistry.unregister(PLUGIN_ID)
    pluginRegistry.unregister('platform-none')
    pluginRegistry.unregister(MAIN_APP_ID)
    await adminDb().rawQuery('DROP TABLE IF EXISTS ??', [TABLE])
  })

  test('the table passes the boot check', async ({ assert }) => {
    assert.deepEqual(await findUnscopedPluginTables([manifest]), [])
  })

  test('a tenantless route writes and reads its platform table', async ({ assert }) => {
    const created = await request(BASE_URL)
      .post(`/api/v1/apps/${PLUGIN_ID}/public/leads`)
      .send({ email: 'lead@example.com' })
    assert.equal(created.status, 201)

    const listed = await request(BASE_URL).get(`/api/v1/apps/${PLUGIN_ID}/public/leads`)

    assert.equal(listed.status, 200)
    assert.deepEqual(listed.body.emails, ['lead@example.com'])
    assert.deepEqual(await tableEmails(), ['lead@example.com'])
  })

  test('the tenant request transaction neither reads nor writes the platform table', async ({
    assert,
  }) => {
    await adminDb().table(TABLE).insert({ email: 'lead@example.com' })
    const { tenant, owner } = await createTenant()
    await setPluginEnabled(tenant, PLUGIN_ID, true)

    const response = await request(BASE_URL)
      .post(`/api/v1/apps/${PLUGIN_ID}/tenant-probe`)
      .set('Cookie', await loginAndGetCookie(owner.email))
      .set('X-Tenant-ID', String(tenant.id))

    assert.equal(response.status, 200)
    assert.deepEqual(response.body.emails, [])
    assert.match(response.body.insertError, RLS_VIOLATION)
    assert.deepEqual(await tableEmails(), ['lead@example.com'])
  })

  test('a job writes the platform table next to its tenant transaction', async ({ assert }) => {
    const { tenant } = await createTenant()
    await setPluginEnabled(tenant, PLUGIN_ID, true)

    const [{ status }] = await runPluginJobs(pluginJobRegistry.list({ pluginId: PLUGIN_ID }))

    assert.equal(status, 'completed')
    assert.deepEqual(await tableEmails(), [`job-${tenant.id}@example.com`])
  })

  test('{name} cannot read or write the platform table')
    .with([
      { name: 'another plugin', settings: { 'app.platform_plugin': 'other-plugin' } },
      { name: 'the system identity', settings: { 'app.user_id': '0', 'app.tenant_id': '0' } },
      { name: 'a connection without context', settings: {} },
    ])
    .run(async ({ assert }, { settings }) => {
      await adminDb().table(TABLE).insert({ email: 'lead@example.com' })

      const asRuntimeRole = (work: (trx: TransactionClientContract) => Promise<unknown>) =>
        db.transaction(async (trx) => {
          await useRuntimeRole(trx)
          for (const [name, value] of Object.entries(settings)) {
            await trx.rawQuery('SELECT set_config(?, ?, true)', [name, value])
          }
          return work(trx)
        })

      assert.deepEqual(await asRuntimeRole(selectEmails), [])
      await assert.rejects(
        () => asRuntimeRole((trx) => insertLead(trx, 'x@example.com')),
        RLS_VIOLATION
      )
      assert.deepEqual(await tableEmails(), ['lead@example.com'])
    })

  test('the main-app reaches its own platform table, not those of another plugin', async ({
    assert,
  }) => {
    await adminDb().rawQuery('TRUNCATE ??', [MAIN_APP_TABLE])
    await adminDb().table(TABLE).insert({ email: 'lead@example.com' })
    const platform = mainAppPlatformDb as PluginPlatformDb

    const seen = await platform.transaction(async (trx) => {
      const client = trx as TransactionClientContract
      await useRuntimeRole(client)
      await client.rawQuery('INSERT INTO ?? (email) VALUES (?)', [MAIN_APP_TABLE, 'r@example.com'])
      const own = await client.rawQuery('SELECT email FROM ??', [MAIN_APP_TABLE])
      return {
        own: own.rows.map((row: { email: string }) => row.email),
        other: await selectEmails(client),
      }
    })

    assert.deepEqual(seen, { own: ['r@example.com'], other: [] })
    assert.deepEqual(
      [...(mainAppCore?.deploymentGrantedCapabilities ?? [])],
      ['core:service:notifications:send']
    )
    assert.deepEqual(
      await findUnscopedPluginTables([pluginRegistry.get(MAIN_APP_ID)!.manifest]),
      []
    )
  })

  test('platformDb is null without core:db:platform', async ({ assert }) => {
    assert.isNull(platformDbWithoutCapability)
  })

  test('a Tier B plugin cannot declare a platform table', async ({ assert }) => {
    const result = pluginRegistry.register({
      ...manifest,
      pluginId: 'platform-tier-b',
      tier: 'B',
      requestedCapabilities: [{ capability: 'app:routes', reason: 'Test' }],
      tables: [{ name: 'plugin_platform-tier-b_leads', scope: 'platform' }],
    })

    assert.isFalse(result.success)
    assert.include(
      result.errors,
      'Table "plugin_platform-tier-b_leads": only Tier C and main-app plugins can declare scope "platform"'
    )
  })
})
