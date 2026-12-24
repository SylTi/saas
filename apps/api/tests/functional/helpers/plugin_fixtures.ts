import {
  pluginRegistry,
  type PluginCapability,
  type PluginManifest,
  type ServerPluginContext,
} from '@saas/plugins-core'
import { serverPluginLoaders } from '@saas/config/plugins/server'
import type Tenant from '#models/tenant'
import { pluginRouteMounter } from '#services/plugins/plugin_route_mounter'
import { adminDb } from './plugin_purchase_fixtures.js'

/**
 * Activate a plugin that only exists in a spec and mount its routes. Call it at import: the
 * routes must exist before the server of the suite starts, so before the first test.
 */
export async function mountPluginFixture(
  manifest: PluginManifest,
  register: (context: ServerPluginContext) => Promise<void> | void,
  coreCapabilities: PluginCapability[] = []
): Promise<void> {
  const { pluginId, requestedCapabilities } = manifest
  const registration = pluginRegistry.register(manifest)
  if (!registration.success) {
    throw new Error(registration.errors.join('; '))
  }
  pluginRegistry.grantCapabilities(
    pluginId,
    requestedCapabilities.map(({ capability }) => capability)
  )
  pluginRegistry.setDeploymentGrantedCoreCapabilities(pluginId, coreCapabilities)
  pluginRegistry.setStatus(pluginId, 'active')

  serverPluginLoaders[pluginId] = async () => ({ register })
  const result = await pluginRouteMounter.mountPlugin(manifest)
  delete serverPluginLoaders[pluginId]
  if (!result.success) {
    throw new Error(result.error)
  }
}

export async function setPluginEnabled(
  tenant: Tenant,
  pluginId: string,
  enabled: boolean
): Promise<void> {
  const now = new Date()
  await adminDb().table('plugin_states').insert({
    tenant_id: tenant.id,
    plugin_id: pluginId,
    version: '1.0.0',
    enabled,
    installed_at: now,
    updated_at: now,
  })
}
