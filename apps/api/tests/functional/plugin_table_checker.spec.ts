import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { PluginManifest, PluginTier } from '@saas/plugins-core'
import { findUnscopedPluginTables } from '#services/plugins/plugin_table_checker'
import { runBeforeBooted } from './helpers/before_booted.js'

const SCOPED = 'plugin_rls-check_scoped'
const UNSCOPED = 'plugin_rls-check_unscoped'
const PLAIN = 'plugin_rlscheck_items'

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

async function createTable(name: string, scoped: boolean): Promise<void> {
  await db.rawQuery('CREATE TABLE ?? (id serial PRIMARY KEY, tenant_id integer NOT NULL)', [name])
  if (scoped) {
    await db.rawQuery('SELECT app.apply_tenant_rls(to_regclass(quote_ident(?)))', [name])
  }
}

async function dropTables(): Promise<void> {
  for (const name of [SCOPED, UNSCOPED, PLAIN]) {
    await db.rawQuery('DROP TABLE IF EXISTS ??', [name])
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
