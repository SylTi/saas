import { test } from '@japa/runner'
import ace from '@adonisjs/core/services/ace'
import type { PluginManifest } from '@saas/plugins-core'
import { serverPluginManifests } from '@saas/config/plugins/server'
import PluginsVerify from '../../commands/plugins_verify.js'

const PLUGIN_ID = 'verify-test'

test.group('plugins:verify', (group) => {
  const originalManifests = { ...serverPluginManifests }

  function replaceManifests(manifests: typeof originalManifests): void {
    for (const pluginId of Object.keys(serverPluginManifests)) {
      delete serverPluginManifests[pluginId]
    }
    Object.assign(serverPluginManifests, manifests)
  }

  group.each.setup(() => {
    ace.ui.switchMode('raw')

    return () => {
      ace.ui.switchMode('normal')
      replaceManifests(originalManifests)
    }
  })

  async function verify(
    loadManifest: () => Promise<PluginManifest>
  ): Promise<{ exitCode?: number; output: string }> {
    replaceManifests({ [PLUGIN_ID]: loadManifest })
    const command = await ace.create(PluginsVerify, [])
    await command.exec()
    const output = command.logger
      .getLogs()
      .map(({ message }) => message)
      .join('\n')
    return { exitCode: command.exitCode, output }
  }

  test('reports a registered plugin whose manifest cannot be loaded', async ({ assert }) => {
    const { exitCode, output } = await verify(async () => {
      throw new Error('identity mismatch')
    })

    assert.equal(exitCode, 1)
    assert.include(output, `[${PLUGIN_ID}] Manifest could not be loaded`)
  })

  test('reports a structurally invalid manifest instead of crashing on it', async ({ assert }) => {
    const { exitCode, output } = await verify(
      async () => ({ pluginId: PLUGIN_ID, tier: 'A' }) as PluginManifest
    )

    assert.equal(exitCode, 1)
    assert.include(output, `[${PLUGIN_ID}] Manifest:`)
    assert.include(output, 'requestedCapabilities')
  })
})
