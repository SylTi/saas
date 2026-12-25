import {
  PluginActorRequiredError,
  type PermissionsFacade,
  type ResourceRegistryFacade,
  type UsersFacade,
} from '@saas/plugins-core'
import { resourceProviderRegistry } from '../resource_provider_registry.js'

/**
 * Facades of a public tenant route. What members, resources and permissions a request may
 * see depends on its user, so without one these services refuse every call.
 */
export function createActorRequiredFacades(pluginId: string): {
  users: UsersFacade
  resources: ResourceRegistryFacade
  permissions: PermissionsFacade
} {
  const refuse = (service: string) => async (): Promise<never> => {
    throw new PluginActorRequiredError(pluginId, service)
  }
  const users = refuse('users')
  const resources = refuse('resources')
  const permissions = refuse('permissions')

  return {
    users: { findById: users, findByIds: users, search: users, currentUser: users },
    resources: {
      getRegisteredTypes: () => resourceProviderRegistry.getRegisteredTypes(),
      resolve: resources,
      exists: resources,
    },
    permissions: {
      check: permissions,
      require: permissions,
      grant: permissions,
      revoke: permissions,
    },
  }
}
