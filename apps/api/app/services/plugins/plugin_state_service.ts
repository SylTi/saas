/**
 * Plugin State Service
 *
 * Lets a plugin ask whether it is enabled for a tenant the core did not check for it.
 */

import type { PluginStateService } from '@saas/plugins-core'
import { findEnabledPlugins } from './plugin_hook_tenant_gate.js'

export function createPluginStateService(pluginId: string): PluginStateService {
  return {
    async isEnabledForTenant(tenantId: number): Promise<boolean> {
      // Tenant 0 is the system context
      if (!Number.isInteger(tenantId) || tenantId <= 0) {
        return false
      }
      const enabled = await findEnabledPlugins(tenantId, [pluginId])
      return enabled.has(pluginId)
    },
  }
}
