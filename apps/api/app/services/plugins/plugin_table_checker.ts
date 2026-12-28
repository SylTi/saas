/**
 * Plugin Table Checker
 *
 * Boot-time check that every table a plugin declares exists and is tenant-scoped, or for the
 * platform tables of a Tier C or main-app plugin, only reachable by that plugin's platform client.
 * Plugin migrations opt in to RLS by calling app.apply_tenant_rls() or
 * app.apply_platform_rls(): this catches the ones that forgot, before their tables serve
 * the rows of every tenant.
 */

import app from '@adonisjs/core/services/app'
import type { Database } from '@adonisjs/lucid/database'
import {
  isGlobalPluginTable,
  type PluginManifest,
  type PluginTableDeclaration,
} from '@saas/plugins-core'

/**
 * Why a table is not scoped as declared, or null when it is.
 */
async function findTableProblem(
  db: Database,
  pluginId: string,
  { name: tableName, scope }: PluginTableDeclaration
): Promise<string | null> {
  // Not ?::regclass: it reads the name as SQL, folding case and splitting on dots.
  // quote_ident() looks up the exact name, such as plugin_my-plugin_items.
  const result = await db.rawQuery<{ rows: Array<{ oid: number | null }> }>(
    'SELECT to_regclass(quote_ident(?))::oid AS oid',
    [tableName]
  )
  const oid = result.rows[0]?.oid
  if (!oid) {
    return `Table "${tableName}" does not exist`
  }

  try {
    if (scope === 'platform') {
      await db.rawQuery('SELECT app.assert_platform_table(?::oid::regclass, ?)', [oid, pluginId])
    } else {
      await db.rawQuery('SELECT app.assert_tenant_scoped_table(?::oid::regclass)', [oid])
    }
    return null
  } catch (error) {
    return `Table "${tableName}": ${error instanceof Error ? error.message : String(error)}`
  }
}

/**
 * List the declared tables of these plugins that are missing or not scoped as declared.
 * The main-app's global tables are exempt: other tiers cannot declare any.
 */
export async function findUnscopedPluginTables(manifests: PluginManifest[]): Promise<string[]> {
  // Not the db service: it is only set once the app has booted, and this runs while it boots
  const db: Database = await app.container.make('lucid.db')
  const problems: string[] = []

  for (const manifest of manifests) {
    for (const table of manifest.tables ?? []) {
      if (isGlobalPluginTable(manifest, table.name)) {
        continue
      }
      const problem = await findTableProblem(db, manifest.pluginId, table)
      if (problem) {
        problems.push(`[${manifest.pluginId}] ${problem}`)
      }
    }
  }

  return problems
}
