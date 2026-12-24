/**
 * Plugin Hook Tenant Gate
 *
 * Handlers are registered once per process. When a hook is dispatched for a tenant, this
 * check limits it to the plugins enabled for that tenant, with one query per dispatch.
 */

import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { ACTION_HOOKS, type HookTenantGate } from '@saas/plugins-core'
import PluginState from '#models/plugin_state'
import { systemOps } from '#services/system_operation_service'
import {
  currentTenantTransaction,
  runDetachedFromRequest,
  waitForCommit,
} from '#utils/rls_transaction'
import { isDetachedAction } from './plugin_hook_capabilities.js'

export const allowEnabledPlugins: HookTenantGate = async ({ hookName, tenantId, pluginIds }) => {
  if (!isDetachedAction(hookName)) {
    return findEnabledPlugins(tenantId, pluginIds)
  }

  // Nobody waits for these: the query must not run on the connection of the request, and
  // the handlers must not run when the request is rolled back
  if (!(await waitForCommit())) {
    return null
  }

  // The plugin states are deleted with the tenant, so nothing is left to check, and a plugin
  // that is not tenantless must still be able to clean up
  if (hookName === ACTION_HOOKS['team:deleted']) {
    return new Set(pluginIds)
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

  const tenantTransaction = currentTenantTransaction(tenantId)
  if (tenantTransaction) {
    return query(tenantTransaction)
  }
  // On its own connection: on the one of the request, the queries that the plugin runs in
  // parallel would see the other tenant
  return runDetachedFromRequest(() => systemOps.withTenantContext(tenantId, query))
}
