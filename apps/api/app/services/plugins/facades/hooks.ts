import type {
  HookDispatchResult,
  HooksFacade,
  PluginHttpContext,
  PluginManifest,
} from '@saas/plugins-core'
import { hookRegistry } from '@saas/plugins-core'
import { dispatchForTenant } from '../plugin_hook_connection.js'
import { assertFreshContext, requireTenantContext } from './context.js'

export function createHooksFacade(
  pluginId: string,
  manifest: PluginManifest,
  boundContext: PluginHttpContext
): HooksFacade {
  const declared = {
    definedHooks: new Set(manifest.definedHooks ?? []),
    definedFilters: new Set(manifest.definedFilters ?? []),
  }

  function assertDeclaredHook(field: keyof typeof declared, hook: string): void {
    if (!hook.startsWith(`${pluginId}:`)) {
      throw new Error(`Hook "${hook}" must be namespaced with "${pluginId}:"`)
    }
    if (!declared[field].has(hook)) {
      throw new Error(`Hook "${hook}" is not declared in manifest.${field}`)
    }
  }

  return {
    async dispatchAction(hook: string, ...args: unknown[]): Promise<HookDispatchResult> {
      assertFreshContext(pluginId, boundContext)

      assertDeclaredHook('definedHooks', hook)

      const context = requireTenantContext(boundContext)
      return dispatchForTenant(context, () =>
        hookRegistry.dispatchActionForTenant(context.tenantId, hook, ...args)
      )
    },

    async applyFilters<T>(hook: string, initial: T, ...args: unknown[]): Promise<T> {
      assertFreshContext(pluginId, boundContext)

      assertDeclaredHook('definedFilters', hook)

      const context = requireTenantContext(boundContext)
      return dispatchForTenant(context, () =>
        hookRegistry.applyFiltersForTenant(context.tenantId, hook, initial, ...args)
      )
    },
  }
}
