/**
 * Plugin Hook Tenant Gate
 *
 * Handlers are registered once per process. When a hook is dispatched for a tenant, this
 * check limits it to the plugins enabled for that tenant, with one query per dispatch.
 */

import { HttpContext } from '@adonisjs/core/http'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { ACTION_HOOKS, type HookTenantGate } from '@saas/plugins-core'
import PluginState from '#models/plugin_state'
import { systemOps } from '#services/system_operation_service'
import {
  currentRlsTransaction,
  runDetachedFromRequest,
  waitForCommit,
} from '#utils/rls_transaction'
import { isDetachedAction } from './plugin_hook_capabilities.js'

export const allowEnabledPlugins: HookTenantGate = async ({ hookName, tenantId, pluginIds }) => {
  // The plugin states are deleted with the tenant, so nothing is left to check, and a plugin
  // that is not tenantless must still be able to clean up
  if (hookName === ACTION_HOOKS['team:deleted']) {
    return new Set(pluginIds)
  }

  if (!isDetachedAction(hookName)) {
    return findEnabledPlugins(tenantId, pluginIds)
  }

  // Nobody waits for these: the query must not run on the connection of the request, and
  // the handlers must not run when the request is rolled back
  if (!(await waitForCommit())) {
    return null
  }
  return findEnabledPlugins(tenantId, pluginIds)
}

/** Which of these plugins are enabled for the tenant */
export async function findEnabledPlugins(
  tenantId: number,
  pluginIds: string[]
): Promise<ReadonlySet<string>> {
  const query = async (client: TransactionClientContract): Promise<ReadonlySet<string>> => {
    const states = await PluginState.query({ client })
      .select('plugin_id')
      .where('tenant_id', tenantId)
      .where('enabled', true)
      .whereIn('plugin_id', pluginIds)
    return new Set(states.map((state) => state.pluginId))
  }

  const tenantTransaction = findTenantTransaction(tenantId)
  if (tenantTransaction) {
    return query(tenantTransaction)
  }
  // On its own connection: on the one of the request, the queries that the plugin runs in
  // parallel would see the other tenant
  return runDetachedFromRequest(() => systemOps.withTenantContext(tenantId, query))
}

/**
 * The transaction of the request when it is already bound to this tenant. Reading through it
 * changes no RLS context, so it is safe even for a plugin that does not await its dispatch.
 */
function findTenantTransaction(tenantId: number): TransactionClientContract | undefined {
  const ctx = HttpContext.get()
  const requestTenantId = ctx?.tenant?.id ?? ctx?.plugin?.tenantId
  const trx = currentRlsTransaction()
  return trx && trx === ctx?.tenantDb && requestTenantId === tenantId ? trx : undefined
}
