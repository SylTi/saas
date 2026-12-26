/**
 * Plugin Platform DB
 *
 * The database client of a Tier C plugin for its platform tables ("core:db:platform"): the
 * tables that belong to the whole app instead of a tenant.
 *
 * app.apply_platform_rls() gives these tables a single policy that only lets rows through when
 * app.platform_plugin names their plugin. That setting is only set here, so no tenant request,
 * job transaction or system context of the core reaches them. In return the transaction of a
 * platform client has no tenant and no user, so it reaches no tenant row.
 */

import db from '@adonisjs/lucid/services/db'
import type { PluginPlatformDb } from '@saas/plugins-core'

const PLATFORM_CONNECTION = 'plugin_platform_db'
const MAX_PLATFORM_CONNECTIONS = 4

/**
 * Connections of their own: the caller may hold one of the main pool, for its request or its
 * job, and waiting for a second one of the same pool could leave concurrent callers waiting
 * on each other.
 */
function platformConnection(): ReturnType<typeof db.connection> {
  const primary = db.manager.get(db.primaryConnectionName)
  if (primary && !db.manager.has(PLATFORM_CONNECTION)) {
    db.manager.add(PLATFORM_CONNECTION, {
      ...primary.config,
      pool: { min: 0, max: MAX_PLATFORM_CONNECTIONS },
    })
  }
  return db.connection(PLATFORM_CONNECTION)
}

export function createPluginPlatformDb(pluginId: string): PluginPlatformDb {
  return {
    transaction<T>(callback: (trx: unknown) => Promise<T>): Promise<T> {
      return platformConnection().transaction(async (trx) => {
        await trx.rawQuery(
          "SELECT set_config('app.platform_plugin', ?, true), " +
            "set_config('app.tenant_id', '', true), set_config('app.user_id', '', true)",
          [pluginId]
        )
        return callback(trx)
      })
    },
  }
}
