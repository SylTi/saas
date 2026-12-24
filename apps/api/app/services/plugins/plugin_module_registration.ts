/**
 * Plugin Module Registration
 *
 * Registers what a plugin's server module provides at boot: hook handlers and the
 * authorization resolver of its namespace.
 */

import type { ActionCallback, PluginManifest } from '@saas/plugins-core'
import { pluginRegistry, hookRegistry, FILTER_HOOKS, ACTION_HOOKS } from '@saas/plugins-core'
import { serverPluginLoaders } from '@saas/config/plugins/server'
import { assertHookAllowed, detachActionHandler } from './plugin_hook_capabilities.js'
import { resourceProviderRegistry } from './resource_provider_registry.js'
import { namespaceRegistry } from '#services/authz/namespace_registry'
import type { AuthzResolver } from '@saas/shared'

export const RESOURCES_HOOK = ACTION_HOOKS['app:resources.register']

export type ResourceFailure = { pluginId: string; error: unknown }

/** Whether plugins of this tier may have server features: routes, migrations, authorization. */
export function isServerTier({ tier }: PluginManifest): boolean {
  return tier === 'B' || tier === 'C' || tier === 'main-app'
}

/**
 * Register hooks declared in manifest.
 */
export async function registerHooks(
  manifest: PluginManifest,
  resourceFailures: ResourceFailure[]
): Promise<void> {
  if (!manifest.hooks || manifest.hooks.length === 0) {
    return
  }

  // Load plugin module to get hook handlers
  const loader = serverPluginLoaders[manifest.pluginId]
  if (!loader) {
    return
  }

  const pluginModule = await loader()

  // Build sets of known hook names for O(1) lookup
  const knownFilterHooks = new Set<string>(Object.values(FILTER_HOOKS))
  const knownActionHooks = new Set<string>(Object.values(ACTION_HOOKS))

  for (const hookReg of manifest.hooks) {
    assertHookAllowed(manifest, hookReg.hook)

    // Get handler function from plugin module
    const handler = (pluginModule as Record<string, unknown>)[hookReg.handler]
    if (typeof handler !== 'function') {
      console.warn(
        `[PluginBootService] Hook handler "${hookReg.handler}" not found in plugin "${manifest.pluginId}"`
      )
      continue
    }

    // Determine if it's a filter or action based on known hook constants
    // Priority: known filter > known action > fallback to filter for UI hooks
    const isKnownFilter = knownFilterHooks.has(hookReg.hook)
    const isKnownAction = knownActionHooks.has(hookReg.hook)

    // Warn if hook is unknown (not in either constant)
    if (!isKnownFilter && !isKnownAction) {
      console.warn(
        `[PluginBootService] Unknown hook "${hookReg.hook}" from plugin "${manifest.pluginId}". ` +
          'Consider adding it to FILTER_HOOKS or ACTION_HOOKS constants.'
      )
    }

    // Classify: known action → action, everything else → filter (safer default for UI hooks)
    const isAction = isKnownAction && !isKnownFilter

    if (isAction) {
      hookRegistry.addAction(
        hookReg.hook,
        manifest.pluginId,
        hookReg.hook === RESOURCES_HOOK
          ? isolateResourceHandler(manifest.pluginId, handler as ActionCallback, resourceFailures)
          : detachActionHandler(manifest.pluginId, hookReg.hook, handler as ActionCallback),
        {
          priority: hookReg.priority,
          tenantless: hookReg.tenantless,
        }
      )
    } else {
      hookRegistry.addFilter(
        hookReg.hook,
        manifest.pluginId,
        handler as (data: unknown) => unknown,
        {
          priority: hookReg.priority,
          tenantless: hookReg.tenantless,
        }
      )
    }
  }
}

/**
 * Bind a resource registration handler to its plugin: it gets a registry that
 * remembers who registered what, and its failure is recorded against the plugin.
 */
function isolateResourceHandler(
  pluginId: string,
  handler: ActionCallback,
  failures: ResourceFailure[]
): ActionCallback {
  return async (_data, context) => {
    try {
      await handler({ registry: resourceProviderRegistry.forPlugin(pluginId) }, context)
    } catch (error) {
      failures.push({ pluginId, error })
    }
  }
}

/**
 * Register authz resolver for a plugin namespace.
 */
export async function registerAuthzResolver(manifest: PluginManifest): Promise<void> {
  const authzNamespace = manifest.tier === 'C' ? `${manifest.pluginId}.` : manifest.authzNamespace
  if (!authzNamespace) {
    return
  }

  // Security: Plugin MUST have app:authz capability to register an authz resolver
  const plugin = pluginRegistry.get(manifest.pluginId)
  if (!plugin || !plugin.grantedCapabilities.includes('app:authz')) {
    console.warn(
      `[PluginBootService] Plugin "${manifest.pluginId}" declares authzNamespace but lacks app:authz capability. Skipping authz resolver registration.`
    )
    return
  }

  // Load plugin module to get resolver
  const loader = serverPluginLoaders[manifest.pluginId]
  if (!loader) {
    return
  }

  const pluginModule = await loader()

  // Look for authzResolver export
  const resolver = (pluginModule as Record<string, unknown>).authzResolver as
    AuthzResolver | undefined
  if (!resolver || typeof resolver !== 'function') {
    console.warn(
      `[PluginBootService] No authzResolver export found in plugin "${manifest.pluginId}"`
    )
    return
  }

  // Register the namespace
  namespaceRegistry.register(manifest.pluginId, authzNamespace, resolver)
  console.log(
    `[PluginBootService] Registered authz namespace "${authzNamespace}" for plugin "${manifest.pluginId}"`
  )
}
