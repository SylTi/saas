import { describe, it, expect, vi } from 'vitest'

vi.mock('../../config/plugins.config.js', () => ({
  ALL_PLUGINS: {
    demo: {
      id: 'demo',
      packageName: '@plugins/demo',
      clientImport: async () => ({ default: 'demo-client' }),
      manifestImport: async () => ({ pluginId: 'demo' }),
    },
  },
  extractManifest: (imported: unknown) => imported,
  getMainAppPluginId: () => 'demo',
}))

import {
  clientPluginLoaders,
  hasClientEntrypoint,
  loadClientPlugin,
  loadClientPluginManifest,
} from '../../config/plugins.client.ts'

describe('client plugin lookup maps', () => {
  it('resolves registered plugins', async () => {
    expect(hasClientEntrypoint('demo')).toBe(true)
    expect(await loadClientPluginManifest('demo')).toEqual({ pluginId: 'demo' })
    expect(await loadClientPlugin('demo')).toEqual({ default: 'demo-client' })
  })

  it.each(['constructor', 'toString', '__proto__'])(
    'treats inherited object key "%s" as an unknown plugin',
    async (pluginId) => {
      expect(clientPluginLoaders[pluginId]).toBeUndefined()
      expect(hasClientEntrypoint(pluginId)).toBe(false)
      expect(await loadClientPluginManifest(pluginId)).toBeNull()
      expect(await loadClientPlugin(pluginId)).toBeNull()
    }
  )
})
