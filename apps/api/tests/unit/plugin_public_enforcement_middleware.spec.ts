import { test } from '@japa/runner'
import sinon from 'sinon'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import { pluginRegistry, type PluginManifest } from '@saas/plugins-core'
import PluginState from '#models/plugin_state'
import PluginPublicEnforcementMiddleware from '#middleware/plugin_public_enforcement_middleware'

function createManifest(): PluginManifest {
  return {
    pluginId: 'calendar',
    packageName: '@plugins/calendar',
    version: '1.0.0',
    tier: 'C',
    requestedCapabilities: [],
    features: {
      booking: { defaultEnabled: true },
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

function createCtx(overrides?: { tenantIdParam?: string; tenantIdHeader?: string }) {
  return {
    request: {
      param: sinon.stub().callsFake((key: string) => {
        if (key === 'tenantId') {
          return overrides?.tenantIdParam
        }
        return undefined
      }),
      header: sinon.stub().returns(overrides?.tenantIdHeader),
      cookie: sinon.stub().returns(undefined),
    },
    response: createResponseStubs(),
    plugin: undefined,
  }
}

test.group('PluginPublicEnforcementMiddleware', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.teardown(() => {
    sandbox.restore()
  })

  test('returns TenantRequired when required features are checked without tenant hint', async ({
    assert,
  }) => {
    const middleware = new PluginPublicEnforcementMiddleware()
    const ctx = createCtx()

    sandbox.stub(pluginRegistry, 'get').returns({
      manifest: createManifest(),
      status: 'active',
      grantedCapabilities: [],
    } as never)

    const next = sandbox.stub().resolves()
    await middleware.handle(ctx as never, next as never, {
      guards: ['calendar'],
      requiredFeatures: ['booking'],
    })

    assert.isTrue(ctx.response.badRequest.calledOnce)
    assert.deepEqual(ctx.response.badRequest.firstCall.args[0], {
      error: 'TenantRequired',
      message: 'tenantId route parameter is required for public plugin feature checks',
    })
    assert.isFalse(next.called)
  })

  test('allows public route when plugin is active and enabled for tenant', async ({ assert }) => {
    const middleware = new PluginPublicEnforcementMiddleware()
    const ctx = createCtx({ tenantIdParam: '42' })

    sandbox.stub(pluginRegistry, 'get').returns({
      manifest: createManifest(),
      status: 'active',
      grantedCapabilities: ['app:routes'],
    } as never)

    const queryBuilder = {
      where: sandbox.stub().returnsThis(),
      first: sandbox.stub().resolves({
        enabled: true,
        config: { features: { booking: true } },
      }),
    }
    sandbox.stub(PluginState, 'query').returns(queryBuilder as never)
    sandbox.stub(db, 'transaction').callsFake(async (callback: any) => {
      const trx = {
        rawQuery: sandbox.stub().resolves({ rows: [] }),
      }
      return callback(trx)
    })

    const next = sandbox.stub().resolves()
    await middleware.handle(ctx as never, next as never, {
      guards: ['calendar'],
      requiredFeatures: ['booking'],
    })

    assert.isTrue(next.calledOnce)
    assert.exists((ctx as { plugin?: { id: string } }).plugin)
    assert.equal((ctx as { plugin?: { id: string } }).plugin?.id, 'calendar')
  })

  function stubActivePlugin(): void {
    sandbox.stub(pluginRegistry, 'get').returns({
      manifest: createManifest(),
      status: 'active',
      grantedCapabilities: ['app:routes'],
    } as never)
  }

  function stubPluginState(
    state: { enabled: boolean; config: null } | null,
    rawQuery = sandbox.stub().resolves({ rows: [] })
  ): sinon.SinonStub {
    const queryBuilder = {
      where: sandbox.stub().returnsThis(),
      first: sandbox.stub().resolves(state),
    }
    sandbox.stub(PluginState, 'query').returns(queryBuilder as never)
    return sandbox
      .stub(db, 'transaction')
      .callsFake((async (callback: (trx: unknown) => Promise<unknown>) =>
        callback({ rawQuery })) as never)
  }

  test('requires a tenant unless the route opted out', async ({ assert }) => {
    stubActivePlugin()
    const ctx = createCtx()
    const next = sandbox.stub().resolves()

    await new PluginPublicEnforcementMiddleware().handle(ctx as never, next as never, {
      guards: ['calendar'],
    })

    assert.equal(ctx.response.badRequest.firstCall.args[0].error, 'TenantRequired')
    assert.isFalse(next.called)
  })

  test('a tenantless route runs without plugin state and ignores tenant hints', async ({
    assert,
  }) => {
    stubActivePlugin()
    const transaction = stubPluginState({ enabled: true, config: null })
    const ctx = createCtx({ tenantIdHeader: '42' })
    const next = sandbox.stub().resolves()

    await new PluginPublicEnforcementMiddleware().handle(ctx as never, next as never, {
      guards: ['calendar'],
      tenantless: true,
    })

    const { plugin } = ctx as unknown as { plugin: HttpContext['plugin'] }
    assert.isTrue(next.calledOnce)
    assert.equal(plugin?.id, 'calendar')
    assert.isUndefined(plugin?.state)
    assert.isUndefined(plugin?.tenantId)
    assert.isUndefined((ctx as unknown as HttpContext).tenantDb)
    assert.isFalse(transaction.called)
  })

  test('an invalid tenantId param is not replaced by the header', async ({ assert }) => {
    stubActivePlugin()
    const transaction = stubPluginState({ enabled: true, config: null })
    const ctx = createCtx({ tenantIdParam: '12abc', tenantIdHeader: '42' })
    const next = sandbox.stub().resolves()

    await new PluginPublicEnforcementMiddleware().handle(ctx as never, next as never, {
      guards: ['calendar'],
    })

    assert.isTrue(ctx.response.badRequest.calledOnce)
    assert.isFalse(transaction.called)
    assert.isFalse(next.called)
  })

  test('a tenantId param above the range of our ids is refused without a query', async ({
    assert,
  }) => {
    stubActivePlugin()
    const transaction = stubPluginState({ enabled: true, config: null })
    const ctx = createCtx({ tenantIdParam: '2147483648' })
    const next = sandbox.stub().resolves()

    await new PluginPublicEnforcementMiddleware().handle(ctx as never, next as never, {
      guards: ['calendar'],
    })

    assert.isTrue(ctx.response.badRequest.calledOnce)
    assert.isFalse(transaction.called)
    assert.isFalse(next.called)
  })

  test('exposes the tenant that was checked', async ({ assert }) => {
    stubActivePlugin()
    stubPluginState({ enabled: true, config: null })
    const ctx = createCtx({ tenantIdHeader: '42' })
    const next = sandbox.stub().resolves()

    await new PluginPublicEnforcementMiddleware().handle(ctx as never, next as never, {
      guards: ['calendar'],
    })

    assert.isTrue(next.calledOnce)
    assert.equal((ctx as unknown as { plugin: HttpContext['plugin'] }).plugin?.tenantId, 42)
  })

  test('runs the handler in one transaction bound to the tenant, without a user', async ({
    assert,
  }) => {
    stubActivePlugin()
    const rawQuery = sandbox.stub().resolves({ rows: [] })
    const transaction = stubPluginState({ enabled: true, config: null }, rawQuery)
    const ctx = createCtx({ tenantIdParam: '42' }) as unknown as HttpContext
    const next = sandbox.stub().callsFake(async () => {
      assert.strictEqual(ctx.tenantDb?.rawQuery, rawQuery as never)
    })

    await new PluginPublicEnforcementMiddleware().handle(ctx, next as never, {
      guards: ['calendar'],
    })

    assert.isTrue(next.calledOnce)
    assert.isTrue(transaction.calledOnce)
    assert.deepEqual(
      rawQuery.args.map(([, bindings]) => bindings),
      [['42']]
    )
    assert.isUndefined(ctx.tenant)
  })

  test('public handlers never hold more than half of the connection pool', async ({ assert }) => {
    stubActivePlugin()
    const transaction = stubPluginState({ enabled: true, config: null })
    const { promise: slowWork, resolve: finish } = Promise.withResolvers<void>()

    const requests = Array.from({ length: 7 }, () =>
      new PluginPublicEnforcementMiddleware().handle(
        createCtx({ tenantIdParam: '42' }) as never,
        () => slowWork,
        { guards: ['calendar'] }
      )
    )
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(transaction.callCount, 5)

    finish()
    await Promise.all(requests)
    assert.equal(transaction.callCount, 7)
  })

  test('refuses a tenant that disabled the plugin', async ({ assert }) => {
    stubActivePlugin()
    stubPluginState({ enabled: false, config: null })
    const ctx = createCtx({ tenantIdParam: '42' })
    const next = sandbox.stub().resolves()

    await new PluginPublicEnforcementMiddleware().handle(ctx as never, next as never, {
      guards: ['calendar'],
    })

    assert.equal(ctx.response.forbidden.firstCall.args[0].error, 'PluginDisabled')
    assert.isFalse(next.called)
  })
})
