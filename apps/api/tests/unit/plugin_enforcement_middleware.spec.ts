import { test } from '@japa/runner'
import sinon from 'sinon'
import { pluginRegistry, type PluginManifest } from '@saas/plugins-core'
import PluginEnforcementMiddleware from '#middleware/plugin_enforcement_middleware'
import { pluginEnablement } from '#services/plugins/plugin_enablement'

function createManifest(): PluginManifest {
  return {
    pluginId: 'collab',
    packageName: '@plugins/collab',
    version: '1.0.0',
    tier: 'C',
    requestedCapabilities: [],
    features: {
      comments: { defaultEnabled: true },
    },
  }
}

function createResponseStubs() {
  return {
    internalServerError: sinon.stub().returnsThis(),
    notFound: sinon.stub().returnsThis(),
    serviceUnavailable: sinon.stub().returnsThis(),
    badRequest: sinon.stub().returnsThis(),
    forbidden: sinon.stub().returnsThis(),
  }
}

function createCtx(config: Record<string, unknown> | null) {
  return {
    tenant: { id: 7 },
    tenantDb: { id: 'trx' },
    response: createResponseStubs(),
    plugin: undefined,
    pluginState: {
      enabled: true,
      config,
    },
  }
}

function stubPluginStateQuery(
  sandbox: sinon.SinonSandbox,
  pluginState: { enabled: boolean; config: Record<string, unknown> | null }
): sinon.SinonStub {
  return sandbox.stub(pluginEnablement, 'readOne').resolves({ ...pluginState, tierGated: false })
}

test.group('PluginEnforcementMiddleware feature gates', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.teardown(() => {
    sandbox.restore()
  })

  test('returns 403 E_FEATURE_DISABLED when required feature is disabled', async ({ assert }) => {
    const middleware = new PluginEnforcementMiddleware()
    const ctx = createCtx({
      features: {
        comments: false,
      },
    })

    sandbox.stub(pluginRegistry, 'get').returns({
      manifest: createManifest(),
      status: 'active',
      grantedCapabilities: [],
    } as never)
    stubPluginStateQuery(sandbox, ctx.pluginState)

    const next = sandbox.stub().resolves()

    await middleware.handle(ctx as never, next as never, {
      guards: ['collab'],
      requiredFeatures: ['comments'],
    })

    assert.isTrue(ctx.response.forbidden.calledOnce)
    assert.deepEqual(ctx.response.forbidden.firstCall.args[0], {
      error: 'E_FEATURE_DISABLED',
      message: 'Feature comments is disabled for this tenant',
    })
    assert.isFalse(next.called)
  })

  test('allows request when required feature is enabled', async ({ assert }) => {
    const middleware = new PluginEnforcementMiddleware()
    const ctx = createCtx(null)

    sandbox.stub(pluginRegistry, 'get').returns({
      manifest: createManifest(),
      status: 'active',
      grantedCapabilities: ['app:routes'],
    } as never)
    stubPluginStateQuery(sandbox, ctx.pluginState)

    const next = sandbox.stub().resolves()

    await middleware.handle(ctx as never, next as never, {
      guards: ['collab'],
      requiredFeatures: ['comments'],
    })

    assert.isTrue(next.calledOnce)
    assert.exists((ctx as { plugin?: { id: string } }).plugin)
    assert.equal((ctx as { plugin?: { id: string } }).plugin?.id, 'collab')
  })
})

test.group('PluginEnforcementMiddleware tenant enablement', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.teardown(() => {
    sandbox.restore()
  })

  function stubActivePlugin(): void {
    sandbox.stub(pluginRegistry, 'get').returns({
      manifest: createManifest(),
      status: 'active',
      grantedCapabilities: [],
    } as never)
  }

  test('asks the plugin enablement, in the transaction of the request', async ({ assert }) => {
    const ctx = createCtx({ region: 'eu' })
    stubActivePlugin()
    const readOne = stubPluginStateQuery(sandbox, ctx.pluginState)
    const next = sandbox.stub().resolves()

    await new PluginEnforcementMiddleware().handle(ctx as never, next as never, {
      guards: ['collab'],
    })

    assert.deepEqual(readOne.firstCall.args, [ctx.tenantDb, 7, 'collab'])
    assert.isTrue(next.calledOnce)
    assert.deepEqual((ctx as { plugin?: { state?: unknown } }).plugin?.state, {
      config: { region: 'eu' },
    })
  })

  test('refuses a plugin that is not enabled for the tenant, by its tier or its state', async ({
    assert,
  }) => {
    const ctx = createCtx(null)
    stubActivePlugin()
    sandbox
      .stub(pluginEnablement, 'readOne')
      .resolves({ enabled: false, tierGated: true, config: { region: 'eu' } })
    const next = sandbox.stub().resolves()

    await new PluginEnforcementMiddleware().handle(ctx as never, next as never, {
      guards: ['collab'],
    })

    assert.deepEqual(ctx.response.forbidden.firstCall.args[0], {
      error: 'PluginDisabled',
      message: 'Plugin "collab" is not enabled for this tenant',
    })
    assert.isFalse(next.called)
  })
})

test.group('PluginEnforcementMiddleware role gates', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.teardown(() => {
    sandbox.restore()
  })

  async function handleAs(role: string, roles: string[]) {
    const middleware = new PluginEnforcementMiddleware()
    const ctx = { ...createCtx(null), tenant: { id: 7, membership: { role } } }
    sandbox.stub(pluginRegistry, 'get').returns({
      manifest: createManifest(),
      status: 'active',
      grantedCapabilities: [],
    } as never)
    stubPluginStateQuery(sandbox, ctx.pluginState)
    const next = sandbox.stub().resolves()

    await middleware.handle(ctx as never, next as never, { guards: ['collab'], roles })
    return { ctx, next }
  }

  test('returns 403 RoleRequired when the member role is not allowed', async ({ assert }) => {
    const { ctx, next } = await handleAs('member', ['owner', 'admin'])

    assert.isTrue(ctx.response.forbidden.calledOnce)
    assert.deepEqual(ctx.response.forbidden.firstCall.args[0], {
      error: 'RoleRequired',
      message: 'This action requires one of these roles: owner, admin',
    })
    assert.isFalse(next.called)
  })

  test('allows a member whose role is listed', async ({ assert }) => {
    const { ctx, next } = await handleAs('admin', ['owner', 'admin'])

    assert.isTrue(next.calledOnce)
    assert.isFalse(ctx.response.forbidden.called)
  })
})
