/**
 * Plugin Hook Tenant Gate
 *
 * Handlers are registered once per process. When a hook is dispatched for a tenant, this
 * check limits it to the plugins enabled for that tenant, with one query per dispatch.
 */

import { ACTION_HOOKS, type HookTenantGate } from '@saas/plugins-core'
import PluginState from '#models/plugin_state'
import { waitForCommit } from '#utils/rls_transaction'
import { isDetachedAction } from './plugin_hook_capabilities.js'
import { readPluginStates } from './plugin_state_lookup.js'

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
  return readPluginStates(tenantId, async (client) => {
    const states = await PluginState.query({ client })
      .select('plugin_id')
      .where('tenant_id', tenantId)
      .where('enabled', true)
      .whereIn('plugin_id', pluginIds)
    return new Set(states.map((state) => state.pluginId))
  })
}
