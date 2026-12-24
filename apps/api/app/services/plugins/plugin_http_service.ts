import type { PluginHttpService } from '@saas/plugins-core'
import { assertOutboundUrlAllowed, sendOutboundRequest } from '#services/outbound_http_client'
import { pluginCapabilityService } from './plugin_capability_service.js'

/**
 * Create the outbound HTTP service of a plugin. The capability is checked on every call.
 */
export function createPluginHttpService(pluginId: string): PluginHttpService {
  return {
    async request(url, options) {
      pluginCapabilityService.requireCapability(pluginId, 'app:http')
      return sendOutboundRequest(url, options)
    },
    async assertUrlAllowed(url) {
      pluginCapabilityService.requireCapability(pluginId, 'app:http')
      await assertOutboundUrlAllowed(url)
    },
  }
}
