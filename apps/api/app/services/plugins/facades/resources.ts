import type { PluginHttpContext, ResourceRegistryFacade } from '@saas/plugins-core'
import { resourceProviderRegistry } from '../resource_provider_registry.js'
import { readTenantContext } from './context.js'

export function createResourcesFacade(
  pluginId: string,
  boundContext: PluginHttpContext
): ResourceRegistryFacade {
  return {
    getRegisteredTypes: () => resourceProviderRegistry.getRegisteredTypes(),
    resolve: async (type: string, id: string | number) => {
      const tenantContext = readTenantContext(pluginId, boundContext)
      return tenantContext ? resourceProviderRegistry.resolve(type, id, tenantContext) : null
    },
    exists: async (type: string, id: string | number) => {
      const tenantContext = readTenantContext(pluginId, boundContext)
      return tenantContext ? resourceProviderRegistry.exists(type, id, tenantContext) : false
    },
  }
}
