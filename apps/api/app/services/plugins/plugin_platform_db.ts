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
 *
 * Its tenant transactions are the reverse: bound to one tenant, without a user and without the
 * platform context, like the transaction of a job.
 */

import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import {
  PluginTenantDisabledError,
  pluginRegistry,
  type PluginHttpContext,
  type PluginPlatformDb,
} from '@saas/plugins-core'
import PluginState from '#models/plugin_state'
import { setTenantOnlyRlsContext } from '#utils/rls_context'
import {
  followNestedTransactions,
  runDetachedFromRequest,
  runOnTenantTransaction,
  settleDispatches,
} from '#utils/rls_transaction'
import { pluginCapabilityService } from './plugin_capability_service.js'
import { trustPluginJobContext } from './routes_registrar.js'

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

async function findEnabledState(
  trx: TransactionClientContract,
  pluginId: string,
  tenantId: number
): Promise<PluginState> {
  const state = await PluginState.query({ client: trx })
    .where('tenant_id', tenantId)
    .where('plugin_id', pluginId)
    .where('enabled', true)
    .first()
  if (!state) {
    throw new PluginTenantDisabledError(pluginId, tenantId)
  }
  return state
}

function tenantTransaction<T>(
  pluginId: string,
  tenantId: number,
  callback: (tenantDb: unknown, ctx: PluginHttpContext) => Promise<T>
): Promise<T> {
  if (!pluginCapabilityService.canAccessDatabase(pluginId)) {
    pluginCapabilityService.requireCapability(pluginId, 'app:db:read')
  }
  // Tenant 0 is the system context
  if (!Number.isInteger(tenantId) || tenantId <= 0) {
    return Promise.reject(new PluginTenantDisabledError(pluginId, tenantId))
  }

  // Never nested in the transaction of a request: it is bound to another context
  return runDetachedFromRequest(() =>
    platformConnection().transaction(async (trx) => {
      await setTenantOnlyRlsContext(trx, tenantId)
      const state = await findEnabledState(trx, pluginId, tenantId)
      const ctx: PluginHttpContext = {
        tenantDb: trx,
        plugin: {
          id: pluginId,
          tenantId,
          grantedCapabilities: pluginRegistry.get(pluginId)?.grantedCapabilities ?? [],
          state: { config: state.config },
        },
      }
      trustPluginJobContext(ctx, tenantId)
      followNestedTransactions(trx, tenantId)
      return runOnTenantTransaction(trx, tenantId, async () => {
        const result = await callback(trx, ctx)
        await settleDispatches(trx)
        return result
      })
    })
  )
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
    tenantTransaction<T>(
      tenantId: number,
      callback: (tenantDb: unknown, ctx: PluginHttpContext) => Promise<T>
    ): Promise<T> {
      return tenantTransaction(pluginId, tenantId, callback)
    },
  }
}
