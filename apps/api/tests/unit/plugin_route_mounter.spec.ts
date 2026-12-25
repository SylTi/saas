import { test } from '@japa/runner'
import type { HttpContext } from '@adonisjs/core/http'
import type router from '@adonisjs/core/services/router'
import { pluginRegistry, type PluginRuntimeState } from '@saas/plugins-core'
import sinon from 'sinon'
import { pluginBootService } from '#services/plugins/plugin_boot_service'
import { createRoutesRegistrar, type RouteHandler } from '#services/plugins/routes_registrar'
import { auditEventEmitter } from '#services/audit_event_emitter'
import {
  createAuditAdapter,
  isValidPluginRoutePrefix,
  pluginRouteMounter,
} from '#services/plugins/plugin_route_mounter'

test.group('PluginRouteMounter discovery', (group) => {
  const sandbox = sinon.createSandbox()
  group.each.teardown(() => sandbox.restore())

  const design: PluginRuntimeState = {
    manifest: {
      pluginId: 'test-design',
      packageName: '@plugins/test-design',
      version: '1.0.0',
      tier: 'main-app',
      requestedCapabilities: [{ capability: 'ui:design:global', reason: 'Provide the theme' }],
    },
    status: 'active',
    grantedCapabilities: ['ui:design:global'],
  }
  const withRoutes: PluginRuntimeState = {
    ...design,
    manifest: {
      ...design.manifest,
      requestedCapabilities: [
        ...design.manifest.requestedCapabilities,
        { capability: 'app:routes', reason: 'Serve app routes' },
      ],
    },
  }

  test('boot skips a design-only app but reports a denied route request', async ({ assert }) => {
    const active = sandbox.stub(pluginRegistry, 'getActive').returns([design])
    assert.deepEqual(await pluginBootService.mountRoutes(), { mounted: 0, warnings: [] })

    active.returns([withRoutes])
    sandbox.stub(pluginRegistry, 'get').withArgs(withRoutes.manifest.pluginId).returns(withRoutes)
    const result = await pluginBootService.mountRoutes()
    assert.equal(result.mounted, 0)
    assert.deepEqual(result.warnings, [
      'Route mount warning for test-design: Plugin does not have app:routes capability',
    ])
    assert.equal(withRoutes.status, 'active')
  })

  test('batch mounting only attempts plugins that declare routes', async ({ assert }) => {
    const active = sandbox.stub(pluginRegistry, 'getActive').returns([design])
    const mount = sandbox.stub(pluginRouteMounter, 'mountPlugin').resolves({
      pluginId: design.manifest.pluginId,
      success: true,
      routeCount: 1,
    })
    assert.deepEqual(await pluginRouteMounter.mountPluginRoutes(), [])
    assert.isTrue(mount.notCalled)

    active.returns([{ ...withRoutes, grantedCapabilities: ['ui:design:global', 'app:routes'] }])
    await pluginRouteMounter.mountPluginRoutes()
    assert.isTrue(mount.calledOnceWithExactly(withRoutes.manifest))
  })
})

test.group('PluginRouteMounter audit adapter', (group) => {
  const sandbox = sinon.createSandbox()
  group.each.teardown(() => sandbox.restore())

  test('attributes the event to the tenant of the route', async ({ assert }) => {
    const emit = sandbox.stub(auditEventEmitter, 'emit')
    let routeHandler: RouteHandler = () => {}
    const registrar = createRoutesRegistrar('demo', {
      get: (_path: string, handler: RouteHandler) => {
        routeHandler = handler
        return { use: () => {} }
      },
    } as unknown as typeof router)
    await registrar.get('/items', (ctx) =>
      createAuditAdapter('demo').record(ctx, { action: 'viewed', resourceType: 'item' })
    )
    await registrar.commit()

    await routeHandler({
      tenant: { id: 7 },
      auth: { user: { id: 3 } },
      request: {},
    } as unknown as HttpContext)

    assert.equal(emit.firstCall.args[0].tenantId, 7)
  })

  test('records the event of a public tenant route', async ({ assert }) => {
    const emit = sandbox.stub(auditEventEmitter, 'emit')
    let routeHandler: RouteHandler = () => {}
    const registrar = createRoutesRegistrar('demo', {
      post: (_path: string, handler: RouteHandler) => {
        routeHandler = handler
        return { use: () => {} }
      },
    } as unknown as typeof router)
    await registrar.post(
      '/public/:tenantId/items',
      (ctx) => createAuditAdapter('demo').record(ctx, { action: 'sent', resourceType: 'item' }),
      { public: true }
    )
    await registrar.commit()

    await routeHandler({ plugin: { id: 'demo', tenantId: 9 } } as unknown as HttpContext)

    assert.equal(emit.firstCall.args[0].tenantId, 9)
    assert.deepEqual(emit.firstCall.args[0].actor, { type: 'plugin', id: 'demo' })
  })

  test('refuses a context the host did not issue', async ({ assert }) => {
    const emit = sandbox.stub(auditEventEmitter, 'emit')

    await assert.rejects(
      () =>
        createAuditAdapter('demo').record(
          { tenant: { id: 7 } },
          { action: 'viewed', resourceType: 'item' }
        ),
      'audit operations require trusted plugin route context'
    )
    assert.isFalse(emit.called)
  })
})

test.group('PluginRouteMounter prefix validation', () => {
  test('accepts base subpaths within plugin namespace', ({ assert }) => {
    const basePrefix = '/api/v1/apps/notes'

    assert.isTrue(isValidPluginRoutePrefix(basePrefix, '/api/v1/apps/notes/v2'))
    assert.isTrue(isValidPluginRoutePrefix(basePrefix, '/api/v1/apps/notes/v2/admin'))
  })

  test('rejects traversal prefixes that escape plugin namespace', ({ assert }) => {
    const basePrefix = '/api/v1/apps/notes'

    assert.isFalse(isValidPluginRoutePrefix(basePrefix, '/api/v1/apps/notes/../../admin'))
    assert.isFalse(isValidPluginRoutePrefix(basePrefix, '/api/v1/apps/notes/./v2'))
    assert.isFalse(isValidPluginRoutePrefix(basePrefix, '/api/v1/apps/notes//v2'))
  })

  test('rejects prefixes with query/hash/backslash', ({ assert }) => {
    const basePrefix = '/api/v1/apps/notes'

    assert.isFalse(isValidPluginRoutePrefix(basePrefix, '/api/v1/apps/notes/v2?x=1'))
    assert.isFalse(isValidPluginRoutePrefix(basePrefix, '/api/v1/apps/notes/v2#frag'))
    assert.isFalse(isValidPluginRoutePrefix(basePrefix, '/api/v1/apps/notes\\v2'))
  })
})
