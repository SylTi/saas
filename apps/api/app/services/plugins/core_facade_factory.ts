import type {
  CoreFacadeFactory,
  PluginHttpContext,
  PluginManifest,
  RequestScopedFacades,
} from '@saas/plugins-core'
import { createActorRequiredFacades } from './facades/actor_required.js'
import { getTenantContext, isPublicTenantContext } from './facades/context.js'
import { createHooksFacade } from './facades/hooks.js'
import { createNotificationsFacade } from './facades/notifications.js'
import { createBootPermissionsRegistrar, createPermissionsFacade } from './facades/permissions.js'
import { createResourcesFacade } from './facades/resources.js'
import { createUsersFacade } from './facades/users.js'
import { resolveHostContext } from './routes_registrar.js'

const CAP_USERS = 'core:service:users:read'
const CAP_RESOURCES = 'core:service:resources:read'
const CAP_PERMISSIONS = 'core:service:permissions:manage'
const CAP_NOTIFICATIONS = 'core:service:notifications:send'
const CAP_HOOKS = 'core:hooks:define'

function createRequestScopedFacades(
  pluginId: string,
  manifest: PluginManifest,
  boundContext: PluginHttpContext,
  deploymentGrantedCapabilities: ReadonlySet<string>
): RequestScopedFacades {
  const tenantContext = getTenantContext(boundContext)
  const requestCapabilities = new Set<string>()

  // Fail closed: only the plugin the enforcement middleware admitted gets facades
  if (tenantContext && boundContext.plugin?.id === pluginId) {
    const grantedByMiddleware = new Set(boundContext.plugin.grantedCapabilities)
    for (const capability of deploymentGrantedCapabilities) {
      if (grantedByMiddleware.has(capability)) {
        requestCapabilities.add(capability)
      }
    }
  }

  const refused = isPublicTenantContext(boundContext) ? createActorRequiredFacades(pluginId) : null

  const users = requestCapabilities.has(CAP_USERS)
    ? (refused?.users ?? createUsersFacade(pluginId, boundContext))
    : null
  const resources = requestCapabilities.has(CAP_RESOURCES)
    ? (refused?.resources ?? createResourcesFacade(pluginId, boundContext))
    : null

  const permissions = requestCapabilities.has(CAP_PERMISSIONS)
    ? (refused?.permissions ?? createPermissionsFacade(pluginId, boundContext))
    : null
  const notifications = requestCapabilities.has(CAP_NOTIFICATIONS)
    ? createNotificationsFacade(pluginId, boundContext)
    : null

  const hooks = requestCapabilities.has(CAP_HOOKS)
    ? createHooksFacade(pluginId, manifest, boundContext)
    : null

  return {
    grantedCapabilities: requestCapabilities,
    hasCapability(capabilityId: string): boolean {
      return requestCapabilities.has(capabilityId)
    },
    users,
    resources,
    permissions,
    notifications,
    hooks,
  }
}

export function createCoreFacadeFactory(input: {
  pluginId: string
  manifest: PluginManifest
  deploymentGrantedCapabilities: ReadonlySet<string>
}): CoreFacadeFactory {
  const hasPermissions = input.deploymentGrantedCapabilities.has(CAP_PERMISSIONS)

  return {
    forRequest(ctx: PluginHttpContext): RequestScopedFacades {
      return createRequestScopedFacades(
        input.pluginId,
        input.manifest,
        resolveHostContext(ctx),
        input.deploymentGrantedCapabilities
      )
    },
    permissions: hasPermissions ? createBootPermissionsRegistrar(input.pluginId) : null,
    deploymentGrantedCapabilities: input.deploymentGrantedCapabilities,
  }
}
