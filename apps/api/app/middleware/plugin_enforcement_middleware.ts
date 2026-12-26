/**
 * Plugin Enforcement Middleware
 *
 * Enforces that:
 * 1. The plugin exists and is active (not quarantined)
 * 2. The plugin is enabled for the current tenant
 *
 * Note: Capability enforcement happens at boot time via CapabilityEnforcer.
 * This middleware only checks plugin status and tenant enablement at runtime.
 *
 * Must be used AFTER auth and tenant middleware.
 */

import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import PluginState from '#models/plugin_state'
import {
  checkRequiredFeatures,
  checkRequiredRoles,
  isMissingPluginStatesTable,
  refuseDisabledPlugin,
  resolveActivePlugin,
} from '#services/plugins/plugin_request_gate'

/**
 * Plugin Enforcement Middleware.
 *
 * Usage in routes: pluginEnforcement:pluginId
 */
export default class PluginEnforcementMiddleware {
  /**
   * Handle the request.
   *
   * @param ctx - The HTTP context
   * @param next - Next middleware function
   * @param options - Middleware options (pluginId)
   */
  async handle(
    ctx: HttpContext,
    next: NextFn,
    options: { guards?: string[]; requiredFeatures?: string[]; roles?: string[] } = {}
  ): Promise<void> {
    // 1-2. Check that the plugin exists in the registry and is active (not quarantined)
    const plugin = resolveActivePlugin(ctx, options.guards?.[0])
    if (!plugin) {
      return
    }

    // 3. Check if plugin is enabled for tenant
    const tenantId = ctx.tenant?.id
    if (!tenantId) {
      return ctx.response.badRequest({
        error: 'TenantRequired',
        message: 'Tenant context is required for plugin routes',
      })
    }

    // Query plugin state for this tenant
    const tenantDb = ctx.tenantDb
    if (!tenantDb) {
      return ctx.response.internalServerError({
        error: 'DatabaseError',
        message: 'Tenant database context not available',
      })
    }

    try {
      const pluginState = await PluginState.query({ client: tenantDb })
        .where('tenant_id', tenantId)
        .where('plugin_id', plugin.id)
        .first()

      if (!pluginState || !pluginState.enabled) {
        return refuseDisabledPlugin(ctx, plugin.id)
      }

      // 4. Attach plugin context to request
      ctx.plugin = { ...plugin, state: pluginState }

      if (!checkRequiredRoles(ctx, options.roles ?? [])) {
        return
      }

      if (!(await checkRequiredFeatures(ctx, plugin, options.requiredFeatures ?? []))) {
        return
      }

      await next()
    } catch (error) {
      if (isMissingPluginStatesTable(error)) {
        return refuseDisabledPlugin(ctx, plugin.id)
      }

      throw error
    }
  }
}

/**
 * Type augmentation for HttpContext to include plugin information.
 */
declare module '@adonisjs/core/http' {
  interface HttpContext {
    plugin?: {
      id: string
      manifest: import('@saas/plugins-core').PluginManifest
      /** Absent on tenantless public routes: no tenant was checked */
      state?: InstanceType<typeof PluginState>
      /** Public routes: the tenant this plugin was verified to be enabled for */
      tenantId?: number
      grantedCapabilities: string[]
    }
  }
}
