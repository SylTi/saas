import { test } from '@japa/runner'
import sinon from 'sinon'
import type { PluginHttpContext, PluginManifest, RequestScopedFacades } from '@saas/plugins-core'
import TenantMembership from '#models/tenant_membership'
import { authzService } from '#services/authz/authz_service'
import { createCoreFacadeFactory } from '#services/plugins/core_facade_factory'
import { pluginPermissionGrantService } from '#services/plugins/plugin_permission_grant_service'

const PLUGIN_ID = 'wiki'
const OWNER_ID = 1
const OTHER_USER_ID = 2
const CAPABILITIES = [
  'core:service:users:read',
  'core:service:permissions:manage',
  'core:service:notifications:send',
]
const MANIFEST: PluginManifest = {
  pluginId: PLUGIN_ID,
  packageName: '@plugins/wiki',
  version: '1.0.0',
  tier: 'C',
  requestedCapabilities: [],
}

/** Request made by the tenant owner. */
function createContext(plugin: PluginHttpContext['plugin']): PluginHttpContext {
  const tenant = { id: 7, membership: { role: 'owner' } }
  return { tenant, tenantDb: {}, auth: { user: { id: OWNER_ID } }, plugin }
}

function createFacades(
  plugin: PluginHttpContext['plugin'] = { id: PLUGIN_ID, grantedCapabilities: CAPABILITIES }
): RequestScopedFacades {
  return createCoreFacadeFactory({
    pluginId: PLUGIN_ID,
    manifest: MANIFEST,
    deploymentGrantedCapabilities: new Set(CAPABILITIES),
  }).forRequest(createContext(plugin))
}

test.group('Core facades', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.teardown(() => sandbox.restore())

  function stubMembership(membership: { role: string } | null): sinon.SinonStub {
    const query = {
      where: sandbox.stub().returnsThis(),
      first: sandbox.stub().resolves(membership),
    }
    return sandbox.stub(TenantMembership, 'query').returns(query as never)
  }

  test('no facade is granted when the request was admitted for {name}')
    .with([
      { name: 'no plugin', plugin: undefined },
      { name: 'another plugin', plugin: { id: 'other', grantedCapabilities: CAPABILITIES } },
      { name: 'a plugin without grants', plugin: { id: PLUGIN_ID, grantedCapabilities: [] } },
    ])
    .run(({ assert }, { plugin }) => {
      const facades = createCoreFacadeFactory({
        pluginId: PLUGIN_ID,
        manifest: MANIFEST,
        deploymentGrantedCapabilities: new Set(CAPABILITIES),
      }).forRequest(createContext(plugin))

      assert.equal(facades.grantedCapabilities.size, 0)
      assert.isNull(facades.users)
      assert.isNull(facades.permissions)
      assert.isNull(facades.notifications)
    })

  test('permissions.check resolves another user with their own role', async ({ assert }) => {
    stubMembership({ role: 'viewer' })
    const check = sandbox.stub(authzService, 'check').resolves({ allow: false })

    await createFacades().permissions!.check(OTHER_USER_ID, 'wiki.page.delete')

    assert.equal(check.firstCall.args[0].userId, OTHER_USER_ID)
    assert.equal(check.firstCall.args[0].tenantRole, 'viewer')
  })

  test('permissions.check denies a non-member even with an explicit grant', async ({ assert }) => {
    stubMembership(null)
    sandbox.stub(pluginPermissionGrantService, 'hasGrant').resolves(true)
    const check = sandbox.stub(authzService, 'check').resolves({ allow: true })

    const allowed = await createFacades().permissions!.check(OTHER_USER_ID, 'wiki.page.read', {
      type: 'wiki.page',
      id: 1,
    })

    assert.isFalse(allowed)
    assert.isFalse(check.called)
  })

  test('permissions.check uses the bound role for the caller', async ({ assert }) => {
    const query = stubMembership(null)
    const check = sandbox.stub(authzService, 'check').resolves({ allow: true })

    assert.isTrue(await createFacades().permissions!.check(OWNER_ID, 'wiki.page.delete'))
    assert.equal(check.firstCall.args[0].tenantRole, 'owner')
    assert.isFalse(query.called)
  })

  test('permissions.grant refuses a non-member', async ({ assert }) => {
    stubMembership(null)
    const upsert = sandbox.stub(pluginPermissionGrantService, 'upsertGrant').resolves()

    await assert.rejects(
      () =>
        createFacades().permissions!.grant({
          userId: OTHER_USER_ID,
          ability: 'wiki.page.read',
          resource: { type: 'wiki.page', id: 1 },
          grantedBy: OWNER_ID,
        }),
      'Permission grant target must be a tenant member'
    )
    assert.isFalse(upsert.called)
  })

  test('notifications.send rejects the url {$self}')
    .with(['https://evil.example', '//evil.example', '/\\evil.example', '/\t/evil.example'])
    .run(async ({ assert }, url) => {
      const query = stubMembership({ role: 'member' })

      await assert.rejects(
        () =>
          createFacades().notifications!.send({
            recipientId: OTHER_USER_ID,
            type: 'wiki.mention',
            title: 'Mention',
            url,
          }),
        'Notification url must be a relative path starting with "/"'
      )
      assert.isFalse(query.called)
    })
})
