import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { PluginManifest, PluginTier } from '@saas/plugins-core'
import { findUnscopedPluginTables } from '#services/plugins/plugin_table_checker'
import { runBeforeBooted } from './helpers/before_booted.js'

const SCOPED = 'plugin_rls-check_scoped'
const UNSCOPED = 'plugin_rls-check_unscoped'
const PLAIN = 'plugin_rlscheck_items'
const PLATFORM = 'plugin_rls-check_platform'
const PLATFORM_PROBE = 'plugin_rls-check_platform_probe'

function manifest(
  tables: string[],
  globalTables?: string[],
  tier: PluginTier = 'B'
): PluginManifest {
  return {
    pluginId: 'rls-check',
    packageName: '@plugins/rls-check',
    version: '1.0.0',
    tier,
    displayName: 'RLS check',
    description: 'RLS check',
    requestedCapabilities: [],
    tables: tables.map((name) => ({ name, hasTenantId: true })),
    globalTables,
  }
}

/** As the owner of the tables, like a migration: the runtime role cannot create tables */
const owner = (): ReturnType<typeof db.connection> => db.connection('postgres_admin')

async function createTable(name: string, scoped: boolean): Promise<void> {
  await owner().rawQuery('CREATE TABLE ?? (id serial PRIMARY KEY, tenant_id integer NOT NULL)', [
    name,
  ])
  if (scoped) {
    await owner().rawQuery('SELECT app.apply_tenant_rls(to_regclass(quote_ident(?)))', [name])
  }
}

function platformManifest(name: string): PluginManifest {
  return {
    ...manifest([]),
    tier: 'C',
    requestedCapabilities: [{ capability: 'core:db:platform', reason: 'Test' }],
    tables: [{ name, scope: 'platform' }],
  }
}

async function createPlatformTable(name: string, pluginId: string | null): Promise<void> {
  await owner().rawQuery('CREATE TABLE ?? (id serial PRIMARY KEY, label text)', [name])
  if (pluginId) {
    await owner().rawQuery('SELECT app.apply_platform_rls(to_regclass(quote_ident(?)), ?)', [
      name,
      pluginId,
    ])
  }
}

async function dropTables(): Promise<void> {
  for (const name of [SCOPED, UNSCOPED, PLAIN, PLATFORM, PLATFORM_PROBE]) {
    await owner().rawQuery('DROP TABLE IF EXISTS ??', [name])
  }
}

test.group('Plugin table checker', (group) => {
  group.setup(async () => {
    await dropTables()
    await createTable(SCOPED, true)
    await createTable(UNSCOPED, false)
    await createTable(PLAIN, false)
    return dropTables
  })

  test('a tenant-scoped table with a hyphen in its name passes', async ({ assert }) => {
    assert.deepEqual(await findUnscopedPluginTables([manifest([SCOPED])]), [])
  })

  test('a table without RLS fails', async ({ assert }) => {
    const problems = await findUnscopedPluginTables([manifest([PLAIN])])

    assert.lengthOf(problems, 1)
    assert.include(problems[0], `[rls-check] Table "${PLAIN}"`)
    assert.include(problems[0], 'Row Level Security is not enabled')
    assert.include(problems[0], 'Row Level Security is not forced')
    assert.include(problems[0], 'No RLS policies found')
  })

  test('a table with a hyphen in its name and without RLS fails', async ({ assert }) => {
    const problems = await findUnscopedPluginTables([manifest([SCOPED, UNSCOPED])])

    assert.lengthOf(problems, 1)
    assert.include(problems[0], `Table "${UNSCOPED}"`)
    assert.include(problems[0], 'Row Level Security is not enabled')
  })

  test('a declared table that does not exist fails', async ({ assert }) => {
    assert.deepEqual(await findUnscopedPluginTables([manifest(['plugin_rls-check_missing'])]), [
      '[rls-check] Table "plugin_rls-check_missing" does not exist',
    ])
  })

  test('a table the main-app declares global is not checked', async ({ assert }) => {
    assert.deepEqual(
      await findUnscopedPluginTables([manifest([UNSCOPED], [UNSCOPED], 'main-app')]),
      []
    )
  })

  test('a table a Tier B plugin declares global is still checked', async ({ assert }) => {
    const problems = await findUnscopedPluginTables([manifest([UNSCOPED], [UNSCOPED])])

    assert.lengthOf(problems, 1)
    assert.include(problems[0], `[rls-check] Table "${UNSCOPED}"`)
    assert.include(problems[0], 'Row Level Security is not enabled')
  })

  test('works while the providers boot', async ({ assert }) => {
    const output = await runBeforeBooted(`
      const { findUnscopedPluginTables } = await import('#services/plugins/plugin_table_checker')
      const problems = await findUnscopedPluginTables([
        { pluginId: 'rls-check', tables: [{ name: '${SCOPED}', hasTenantId: true }] },
      ])
      console.log('problems: ' + JSON.stringify(problems))
    `)

    assert.include(output, 'problems: []')
  })
})

test.group('Plugin table checker - platform tables', (group) => {
  group.setup(async () => {
    await dropTables()
    await createPlatformTable(PLATFORM, 'rls-check')
    return dropTables
  })
  group.each.teardown(async () => {
    await owner().rawQuery('DROP TABLE IF EXISTS ??', [PLATFORM_PROBE])
  })

  async function problemsOf(table: string): Promise<string[]> {
    return findUnscopedPluginTables([platformManifest(table)])
  }

  test('a platform table set up by app.apply_platform_rls() passes', async ({ assert }) => {
    assert.deepEqual(await problemsOf(PLATFORM), [])
  })

  test('a platform table without RLS fails', async ({ assert }) => {
    await createPlatformTable(PLATFORM_PROBE, null)

    const problems = await problemsOf(PLATFORM_PROBE)

    assert.lengthOf(problems, 1)
    assert.include(problems[0], `[rls-check] Table "${PLATFORM_PROBE}"`)
    assert.include(problems[0], 'Row Level Security is not enabled')
    assert.include(problems[0], 'Row Level Security is not forced')
    assert.include(problems[0], 'No policy for the platform context of plugin "rls-check"')
  })

  test('a platform table whose RLS is not forced fails', async ({ assert }) => {
    await createPlatformTable(PLATFORM_PROBE, 'rls-check')
    await owner().rawQuery('ALTER TABLE ?? NO FORCE ROW LEVEL SECURITY', [PLATFORM_PROBE])

    const problems = await problemsOf(PLATFORM_PROBE)

    assert.lengthOf(problems, 1)
    assert.include(problems[0], 'Row Level Security is not forced')
    assert.notInclude(problems[0], 'not enabled')
  })

  test('a policy that lets the app role read without the platform context fails', async ({
    assert,
  }) => {
    await createPlatformTable(PLATFORM_PROBE, 'rls-check')
    await owner().rawQuery('CREATE POLICY open_read ON ?? FOR SELECT TO app_user USING (true)', [
      PLATFORM_PROBE,
    ])

    const problems = await problemsOf(PLATFORM_PROBE)

    assert.lengthOf(problems, 1)
    assert.include(
      problems[0],
      'Policy open_read admits rows outside the platform context of plugin "rls-check"'
    )
  })

  test('a policy that lets the system identity in fails', async ({ assert }) => {
    await createPlatformTable(PLATFORM_PROBE, 'rls-check')
    await owner().rawQuery(
      'CREATE POLICY system_write ON ?? FOR INSERT WITH CHECK (app_current_user_id() = 0)',
      [PLATFORM_PROBE]
    )

    const problems = await problemsOf(PLATFORM_PROBE)

    assert.lengthOf(problems, 1)
    assert.include(problems[0], 'Policy system_write admits rows outside')
  })

  test('a restrictive policy is accepted: it can only take rows away', async ({ assert }) => {
    await createPlatformTable(PLATFORM_PROBE, 'rls-check')
    await owner().rawQuery(
      'CREATE POLICY no_delete ON ?? AS RESTRICTIVE FOR DELETE USING (false)',
      [PLATFORM_PROBE]
    )

    assert.deepEqual(await problemsOf(PLATFORM_PROBE), [])
  })

  test('a platform table of another plugin fails', async ({ assert }) => {
    await createPlatformTable(PLATFORM_PROBE, 'other-plugin')

    const problems = await problemsOf(PLATFORM_PROBE)

    assert.lengthOf(problems, 1)
    assert.include(problems[0], 'admits rows outside the platform context of plugin "rls-check"')
    assert.include(problems[0], 'No policy for the platform context of plugin "rls-check"')
  })

  test('a tenant-scoped table declared as a platform table fails', async ({ assert }) => {
    await owner().rawQuery('CREATE TABLE ?? (id serial PRIMARY KEY, tenant_id integer NOT NULL)', [
      PLATFORM_PROBE,
    ])
    await owner().rawQuery('SELECT app.apply_tenant_rls(to_regclass(quote_ident(?)))', [
      PLATFORM_PROBE,
    ])

    const problems = await problemsOf(PLATFORM_PROBE)

    assert.lengthOf(problems, 1)
    assert.include(problems[0], '_tenant_select admits rows outside')
  })

  test('a platform table declared as a tenant table keeps the tenant rules', async ({ assert }) => {
    const problems = await findUnscopedPluginTables([manifest([PLATFORM])])

    assert.lengthOf(problems, 1)
    assert.include(problems[0], 'Missing tenant_id column')
  })

  test('a declared platform table that does not exist fails', async ({ assert }) => {
    assert.deepEqual(await problemsOf('plugin_rls-check_missing'), [
      '[rls-check] Table "plugin_rls-check_missing" does not exist',
    ])
  })

  test('the runtime role cannot apply the platform policy', async ({ assert }) => {
    await createPlatformTable(PLATFORM_PROBE, null)

    await assert.rejects(
      () =>
        db.transaction(async (trx) => {
          await trx.rawQuery('SET LOCAL ROLE app_user')
          await trx.rawQuery('SELECT app.apply_platform_rls(to_regclass(quote_ident(?)), ?)', [
            PLATFORM_PROBE,
            'rls-check',
          ])
        }),
      /permission denied for function apply_platform_rls/
    )
  })

  test('the runtime role can run the check', async ({ assert }) => {
    await assert.doesNotReject(() =>
      db.transaction(async (trx) => {
        await trx.rawQuery('SET LOCAL ROLE app_user')
        await trx.rawQuery('SELECT app.assert_platform_table(to_regclass(quote_ident(?)), ?)', [
          PLATFORM,
          'rls-check',
        ])
      })
    )
  })
})
