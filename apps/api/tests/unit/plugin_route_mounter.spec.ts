import { test } from '@japa/runner'
import { pluginRegistry, type PluginRuntimeState } from '@saas/plugins-core'
import sinon from 'sinon'
import { pluginBootService } from '#services/plugins/plugin_boot_service'
import {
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
