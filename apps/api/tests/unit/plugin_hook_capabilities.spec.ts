import { test } from '@japa/runner'
import sinon from 'sinon'
import { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import type { PluginManifest } from '@saas/plugins-core'
import { pluginCapabilityService } from '#services/plugins/plugin_capability_service'
import { assertHookAllowed, detachActionHandler } from '#services/plugins/plugin_hook_capabilities'

test.group('detachActionHandler', (group) => {
  const sandbox = sinon.createSandbox()
  group.each.teardown(() => sandbox.restore())

  function stubRequestTransaction(): sinon.SinonStub {
    const after = sandbox.stub()
    sandbox.stub(HttpContext, 'get').returns({ authDb: { isCompleted: false, after } } as never)
    return after
  }

  test('runs a core action handler after the request transaction commits', async ({ assert }) => {
    const after = stubRequestTransaction()
    const handler = sandbox.stub()

    await detachActionHandler('shop', 'team:created', handler)({ tenantId: 5 })

    assert.isTrue(handler.notCalled)
    assert.isTrue(after.calledOnce)
    assert.equal(after.firstCall.args[0], 'commit')
    after.firstCall.args[1]()
    assert.isTrue(handler.calledOnceWith({ tenantId: 5 }))
  })

  test('logs a failing handler instead of rejecting', async ({ assert }) => {
    const logStub = sandbox.stub(logger, 'error')
    const handler = sandbox.stub().rejects(new Error('boom'))

    await detachActionHandler('shop', 'app:ready', handler)({})

    assert.isTrue(logStub.calledOnce)
    assert.deepInclude(logStub.firstCall.args[0] as unknown as object, {
      pluginId: 'shop',
      hook: 'app:ready',
    })
  })

  test('leaves plugin actions and resource registration unchanged', ({ assert }) => {
    const handler = sandbox.stub()

    assert.strictEqual(detachActionHandler('shop', 'shop:order_paid', handler), handler)
    assert.strictEqual(detachActionHandler('shop', 'app:resources.register', handler), handler)
  })
})

test.group('notification:deliver listeners', (group) => {
  const sandbox = sinon.createSandbox()
  group.each.teardown(() => sandbox.restore())

  test('need the capability to read the database', ({ assert }) => {
    const manifest = { pluginId: 'preferences', tier: 'B' } as PluginManifest
    const requireCapability = sandbox.stub(pluginCapabilityService, 'requireCapability')

    assertHookAllowed(manifest, 'notification:deliver')

    assert.deepEqual(requireCapability.args, [['preferences', 'app:db:read']])
  })
})
