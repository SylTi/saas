import { test } from '@japa/runner'
import sinon from 'sinon'
import type { PluginManifest } from '@saas/plugins-core'
import { createCoreFacadeFactory } from '#services/plugins/core_facade_factory'
import { authzService } from '#services/authz/authz_service'
import { AuthzDeniedError } from '#exceptions/authz_errors'

test.group('Plugin permissions facade', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.teardown(() => {
    sandbox.restore()
  })

  test('require throws AuthzDeniedError for a denied ability', async ({ assert }) => {
    sandbox.stub(authzService, 'check').resolves({ allow: false, reason: 'denied' })
    const factory = createCoreFacadeFactory({
      pluginId: 'notes',
      manifest: {} as PluginManifest,
      deploymentGrantedCapabilities: new Set(['core:service:permissions:manage']),
    })
    const ctx = {
      tenant: { id: 1, membership: { role: 'member' } },
      tenantDb: {},
      auth: { user: { id: 2 } },
      plugin: { id: 'notes', grantedCapabilities: ['core:service:permissions:manage'] },
    }

    const { permissions } = factory.forRequest(ctx as never)
    const error = await permissions!.require(2, 'other.read').catch((caught: unknown) => caught)

    assert.instanceOf(error, AuthzDeniedError)
    assert.equal((error as AuthzDeniedError).ability, 'other.read')
  })
})
