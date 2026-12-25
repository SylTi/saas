import { test } from '@japa/runner'
import sinon from 'sinon'
import { pluginRegistry, type PluginRuntimeState } from '@saas/plugins-core'
import { PluginCapabilityError } from '#exceptions/plugin_errors'
import { createPluginHttpService } from '#services/plugins/plugin_http_service'

test.group('Plugin HTTP service', (group) => {
  const sandbox = sinon.createSandbox()
  group.each.teardown(() => sandbox.restore())

  function grant(grantedCapabilities: PluginRuntimeState['grantedCapabilities']): void {
    sandbox.stub(pluginRegistry, 'get').returns({ grantedCapabilities } as PluginRuntimeState)
  }

  test('refuses a plugin without app:http', async ({ assert }) => {
    grant(['app:routes'])
    const http = createPluginHttpService('demo')

    await assert.rejects(() => http.request('https://8.8.8.8/'), PluginCapabilityError)
    await assert.rejects(() => http.assertUrlAllowed('https://8.8.8.8/'), PluginCapabilityError)
  })

  test('applies the address policy to a plugin with app:http', async ({ assert }) => {
    grant(['app:http'])
    const http = createPluginHttpService('demo')

    await assert.doesNotReject(() => http.assertUrlAllowed('https://8.8.8.8/'))
    await assert.rejects(() => http.request('https://10.0.0.1/'), /not a public address/)
  })
})
