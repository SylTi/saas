import { test } from '@japa/runner'
import sinon from 'sinon'
import type { ApplicationService } from '@adonisjs/core/types'
import { hookRegistry } from '@saas/plugins-core'
import PluginBootProvider from '#providers/plugin_boot_provider'
import { PluginSchemaMismatchError } from '#exceptions/plugin_errors'
import { pluginBootService } from '#services/plugins/plugin_boot_service'

function createProvider(): PluginBootProvider {
  const logger = { info: sinon.stub(), warn: sinon.stub(), fatal: sinon.stub() }
  const app = { container: { make: sinon.stub().resolves(logger) } }
  return new PluginBootProvider(app as unknown as ApplicationService)
}

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key]
  } else {
    process.env[key] = value
  }
}

const FATAL_ERRORS = [
  {
    name: 'an untyped fatal error',
    error: new Error('No main-app plugin found.'),
    label: '[PLUGIN BOOT ERROR]',
  },
  {
    name: 'a schema mismatch',
    error: new PluginSchemaMismatchError({
      pluginId: 'notes',
      expectedVersion: 2,
      actualVersion: 1,
      remediation: 'Run: node ace migration:run',
    }),
    label: '[PLUGIN SCHEMA MISMATCH]',
  },
]

test.group('PluginBootProvider', (group) => {
  const sandbox = sinon.createSandbox()
  const { NODE_ENV: originalNodeEnv, PLUGINS_BOOT_IN_TESTS: originalBootInTests } = process.env

  group.each.teardown(() => {
    sandbox.restore()
    restoreEnv('NODE_ENV', originalNodeEnv)
    restoreEnv('PLUGINS_BOOT_IN_TESTS', originalBootInTests)
  })

  test('stops startup on {name}')
    .with(FATAL_ERRORS)
    .run(async ({ assert }, { error, label }) => {
      process.env.NODE_ENV = 'production'
      sandbox.stub(pluginBootService, 'boot').rejects(error)
      const consoleStub = sandbox.stub(console, 'error')
      const exitStub = sandbox.stub(process, 'exit')
      const hookStub = sandbox.stub(hookRegistry, 'doAction').resolves()

      await createProvider().boot()

      assert.isTrue(exitStub.calledOnceWithExactly(1))
      assert.isTrue(consoleStub.calledWith(label, error.message))
      assert.isFalse(hookStub.called)
    })

  test('keeps starting when a single plugin is quarantined', async ({ assert }) => {
    const quarantined = [{ pluginId: 'broken', error: 'invalid manifest' }]
    process.env.NODE_ENV = 'production'
    sandbox.stub(pluginBootService, 'boot').resolves({
      success: true,
      total: 2,
      active: ['notes'],
      quarantined,
      disabled: [],
      warnings: [],
    })
    const exitStub = sandbox.stub(process, 'exit')
    const hookStub = sandbox.stub(hookRegistry, 'doAction').resolves()

    await createProvider().boot()

    assert.isFalse(exitStub.called)
    // Fired by the routes preload, once plugins have registered their listeners
    assert.isFalse(hookStub.called)
  })

  test('does not exit on a fatal error in test mode', async ({ assert }) => {
    process.env.NODE_ENV = 'test'
    process.env.PLUGINS_BOOT_IN_TESTS = 'true'
    const bootStub = sandbox.stub(pluginBootService, 'boot').rejects(new Error('collision'))
    sandbox.stub(console, 'error')
    const exitStub = sandbox.stub(process, 'exit')

    await createProvider().boot()

    assert.isTrue(bootStub.calledOnce)
    assert.isFalse(exitStub.called)
  })
})
