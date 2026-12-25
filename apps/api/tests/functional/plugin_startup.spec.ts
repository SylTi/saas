import { test } from '@japa/runner'
import { runBeforeBooted } from './helpers/before_booted.js'

test.group('Plugin action handlers during startup', () => {
  test('the error of a handler that fails while the providers boot is logged', async ({
    assert,
  }) => {
    const output = await runBeforeBooted(`
      const { detachActionHandler } = await import('#services/plugins/plugin_hook_capabilities')
      const logger = await app.container.make('logger')
      logger.error = ({ err, pluginId }) => console.log('logged: ' + pluginId + ' ' + err.message)
      const handler = async () => { throw new Error('boom') }
      await detachActionHandler('shop', 'app:boot', handler)({})
    `)

    assert.include(output, 'logged: shop boom')
  })
})
