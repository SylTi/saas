/**
 * Plugin Capability Service
 *
 * Runtime capability checks with fail-closed behavior.
 */

import { pluginRegistry } from '@saas/plugins-core'
import { PluginCapabilityError, PluginNotFoundError } from '#exceptions/plugin_errors'

/**
 * Plugin Capability Service for runtime checks.
 */
export default class PluginCapabilityService {
  /**
   * Check if a plugin has a capability.
   * Returns true/false without throwing.
   */
  hasCapability(pluginId: string, capability: string): boolean {
    const plugin = pluginRegistry.get(pluginId)
    if (!plugin) {
      return false
    }

    return plugin.grantedCapabilities.includes(capability)
  }

  /**
   * Require a plugin to have a capability.
   * @throws {PluginNotFoundError} If plugin is not registered
   * @throws {PluginCapabilityError} If capability is not granted
   */
  requireCapability(pluginId: string, capability: string): void {
    const plugin = pluginRegistry.get(pluginId)
    if (!plugin) {
      throw new PluginNotFoundError(pluginId)
    }

    if (!plugin.grantedCapabilities.includes(capability)) {
      throw new PluginCapabilityError(pluginId, capability)
    }
  }

  /**
   * Check if a plugin can access database.
   */
  canAccessDatabase(pluginId: string): boolean {
    return (
      this.hasCapability(pluginId, 'app:db:read') || this.hasCapability(pluginId, 'app:db:write')
    )
  }

  /**
   * Check if a plugin can register routes.
   */
  canRegisterRoutes(pluginId: string): boolean {
    return this.hasCapability(pluginId, 'app:routes')
  }
}

/**
 * Global capability service instance.
 */
export const pluginCapabilityService = new PluginCapabilityService()
