import { test } from '@japa/runner'
import { runBeforeBooted, runStartup } from './helpers/before_booted.js'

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

  test('a listener a plugin adds in register() receives app:boot', async ({ assert }) => {
    const output = await runStartup(`
      const { serverPluginLoaders } = await import('@saas/config/plugins/server')
      const load = serverPluginLoaders.notes
      serverPluginLoaders.notes = async () => {
        const module = await load()
        const register = async (context) => {
          context.hooks.registerAction('app:boot', ({ active }) => {
            console.log('app:boot received, notes active: ' + active.includes('notes'))
          })
          await module.register(context)
        }
        return { ...module, register }
      }
    `)

    assert.include(output, 'app:boot received, notes active: true')
  })
})
