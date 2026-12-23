import { test } from '@japa/runner'
import sinon from 'sinon'
import type { HttpContext } from '@adonisjs/core/http'
import type router from '@adonisjs/core/services/router'
import { pluginRegistry, type PluginRuntimeState } from '@saas/plugins-core'
import { pluginPublicThrottle, pluginThrottle } from '#start/limiter_plugins'
import {
  createRoutesRegistrar,
  getTrustedPluginRequestScope,
  resolveHostContext,
  type RouteHandler,
} from '#services/plugins/routes_registrar'

type MountedRoute = { path: string; handler: RouteHandler; middleware: unknown[] }

function createFakeRouter(): { router: typeof router; mounted: MountedRoute[] } {
  const mounted: MountedRoute[] = []
  const add = (path: string, handler: RouteHandler): { use: (middleware: unknown[]) => void } => {
    const route: MountedRoute = { path, handler, middleware: [] }
    mounted.push(route)
    return { use: (middleware) => void route.middleware.push(...middleware) }
  }
  return { router: { get: add, post: add } as unknown as typeof router, mounted }
}

/** Limiters are plain functions, named middleware are { name } descriptors. */
function describe(middleware: unknown): unknown {
  return typeof middleware === 'function' ? middleware : (middleware as { name: string }).name
}

test.group('RoutesRegistrar', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.setup(() => {
    sandbox.stub(console, 'log')
  })
  group.each.teardown(() => sandbox.restore())

  function stubCapabilities(grantedCapabilities: string[]): void {
    const state = {
      manifest: { pluginId: 'demo' },
      status: 'active',
      grantedCapabilities,
    } as unknown as PluginRuntimeState
    sandbox.stub(pluginRegistry, 'get').withArgs('demo').returns(state)
  }

  test('throttles private routes after auth and public routes first', async ({ assert }) => {
    const { router: fakeRouter, mounted } = createFakeRouter()
    const registrar = createRoutesRegistrar('demo', fakeRouter)
    await registrar.get('/items', () => {})
    await registrar.post('/public/visits', () => {}, { public: true })

    await registrar.commit()

    assert.deepEqual(mounted[0].middleware.map(describe), [
      'auth',
      pluginThrottle,
      'tenant',
      'pluginEnforcement',
    ])
    assert.deepEqual(mounted[1].middleware.map(describe), [
      pluginPublicThrottle,
      'pluginPublicEnforcement',
    ])
  })

  test('mounts nothing before commit()', async ({ assert }) => {
    const { router: fakeRouter, mounted } = createFakeRouter()
    const registrar = createRoutesRegistrar('demo', fakeRouter)

    await registrar.get('/items', () => {})
    assert.lengthOf(mounted, 0)

    await registrar.commit()
    assert.deepEqual(
      mounted.map(({ path }) => path),
      ['/api/v1/apps/demo/items']
    )
  })

  test('commit() reports an invalid registration that was not awaited', async ({ assert }) => {
    const { router: fakeRouter, mounted } = createFakeRouter()
    const registrar = createRoutesRegistrar('demo', fakeRouter)
    const unhandled = sandbox.stub()
    process.on('unhandledRejection', unhandled)

    try {
      void registrar.get('/valid', () => {})
      void registrar.get('/invalid', () => {}, { requiredFeatures: ['typo'] })
      await new Promise((resolve) => setImmediate(resolve))

      await assert.rejects(
        () => registrar.commit(),
        /Plugin "demo" route requires undeclared feature "typo"/
      )
      assert.isFalse(unhandled.called)
      assert.lengthOf(mounted, 0)
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  test('commit() includes a registration chain that was not awaited', async ({ assert }) => {
    const { router: fakeRouter, mounted } = createFakeRouter()
    const registrar = createRoutesRegistrar('demo', fakeRouter)
    const registerInBackground = async (): Promise<void> => {
      await registrar.get('/first', () => {})
      await registrar.get('/second', () => {})
    }

    void registerInBackground()
    await registrar.commit()

    assert.lengthOf(mounted, 2)
  })

  test('refuses a tenantless route that is private or requires features', async ({ assert }) => {
    const registrar = createRoutesRegistrar('demo', createFakeRouter().router, undefined, {
      pluginId: 'demo',
      packageName: '@plugins/demo',
      version: '1.0.0',
      tier: 'B',
      requestedCapabilities: [],
      features: { booking: { defaultEnabled: true } },
    })

    await assert.rejects(
      () => registrar.get('/items', () => {}, { tenantless: true }),
      /must be public/
    )
    await assert.rejects(
      () =>
        registrar.get('/public/items', () => {}, {
          public: true,
          tenantless: true,
          requiredFeatures: ['booking'],
        }),
      /cannot require features/
    )
  })

  test('refuses the request transaction without a database capability', async ({ assert }) => {
    stubCapabilities(['app:routes'])
    const { router: fakeRouter, mounted } = createFakeRouter()
    const registrar = createRoutesRegistrar('demo', fakeRouter)
    const ctx = {
      tenant: { id: 7, membership: { role: 'member' } },
      auth: { user: { id: 3 } },
      tenantDb: {},
      request: {},
    } as unknown as HttpContext
    const handler = sandbox.stub()
    await registrar.get('/items', handler)
    await registrar.commit()

    await mounted[0].handler(ctx)

    const received = handler.firstCall.args[0] as HttpContext
    assert.throws(() => received.tenantDb, 'Plugin "demo" does not have capability "app:db:read"')
    assert.equal(received.tenant?.id, 7)
    assert.strictEqual(resolveHostContext(received), ctx)
    assert.equal(getTrustedPluginRequestScope(received)?.tenantId, 7)
  })

  test('hands over the host context with a database capability', async ({ assert }) => {
    stubCapabilities(['app:routes', 'app:db:read'])
    const { router: fakeRouter, mounted } = createFakeRouter()
    const registrar = createRoutesRegistrar('demo', fakeRouter)
    const ctx = { tenantDb: {}, request: {} } as unknown as HttpContext
    const handler = sandbox.stub()
    await registrar.get('/items', handler)
    await registrar.commit()

    await mounted[0].handler(ctx)

    assert.strictEqual(handler.firstCall.args[0], ctx)
  })
})
