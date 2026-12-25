/**
 * Plugin Request Gate
 *
 * Checks shared by the authenticated and the public plugin enforcement middlewares.
 * A check that refuses the request sends the response itself.
 */

import type { HttpContext } from '@adonisjs/core/http'
import { pluginRegistry } from '@saas/plugins-core'
import { createPluginFeaturePolicyService } from './plugin_feature_policy_service.js'

export type ActivePlugin = Pick<
  NonNullable<HttpContext['plugin']>,
  'id' | 'manifest' | 'grantedCapabilities'
>

/**
 * Get the plugin of a route, or null once the request is refused because the plugin is
 * unknown or not active.
 */
export function resolveActivePlugin(
  ctx: HttpContext,
  pluginId: string | undefined
): ActivePlugin | null {
  if (!pluginId) {
    ctx.response.internalServerError({
      error: 'PluginEnforcementError',
      message: 'Plugin ID not specified in middleware options',
    })
    return null
  }

  const plugin = pluginRegistry.get(pluginId)
  if (!plugin) {
    ctx.response.notFound({
      error: 'PluginNotFound',
      message: `Plugin "${pluginId}" is not registered`,
    })
    return null
  }

  if (plugin.status === 'quarantined') {
    ctx.response.serviceUnavailable({
      error: 'PluginQuarantined',
      message: `Plugin "${pluginId}" is currently unavailable`,
    })
    return null
  }

  if (plugin.status !== 'active') {
    ctx.response.serviceUnavailable({
      error: 'PluginNotActive',
      message: `Plugin "${pluginId}" is not active (status: ${plugin.status})`,
    })
    return null
  }

  return {
    id: pluginId,
    manifest: plugin.manifest,
    grantedCapabilities: plugin.grantedCapabilities,
  }
}

export function refuseDisabledPlugin(ctx: HttpContext, pluginId: string): void {
  ctx.response.forbidden({
    error: 'PluginDisabled',
    message: `Plugin "${pluginId}" is not enabled for this tenant`,
  })
}

/**
 * Whether a query failed because the plugin_states table doesn't exist yet.
 */
export function isMissingPluginStatesTable(error: unknown): boolean {
  return error instanceof Error && error.message.includes('relation "plugin_states" does not exist')
}

/**
 * Check that the caller's role in the tenant is one the route allows. No roles allows any member.
 *
 * @returns false once the request is refused
 */
export function checkRequiredRoles(ctx: HttpContext, roles: string[]): boolean {
  if (roles.length === 0 || roles.includes(ctx.tenant?.membership.role ?? '')) {
    return true
  }

  ctx.response.forbidden({
    error: 'RoleRequired',
    message: `This action requires one of these roles: ${roles.join(', ')}`,
  })
  return false
}

/**
 * Check the features a route requires. Reads the tenant overrides from ctx.plugin.
 *
 * @returns false once the request is refused
 */
export async function checkRequiredFeatures(
  ctx: HttpContext,
  { id: pluginId, manifest }: ActivePlugin,
  requiredFeatures: string[]
): Promise<boolean> {
  if (requiredFeatures.length === 0) {
    return true
  }

  const featurePolicy = createPluginFeaturePolicyService({ pluginId, manifest })

  for (const featureId of requiredFeatures) {
    const isEnabled = await featurePolicy.has(featureId, ctx)
    if (!isEnabled) {
      ctx.response.forbidden({
        error: 'E_FEATURE_DISABLED',
        message: `Feature ${featureId} is disabled for this tenant`,
      })
      return false
    }
  }

  return true
}
