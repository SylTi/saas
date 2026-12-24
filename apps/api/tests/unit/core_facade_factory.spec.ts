import { test } from '@japa/runner'
import sinon from 'sinon'
import { HttpContext } from '@adonisjs/core/http'
import {
  PluginActorRequiredError,
  StaleFacadeUsageError,
  hookRegistry,
  type PluginHttpContext,
  type PluginManifest,
  type RequestScopedFacades,
} from '@saas/plugins-core'
import Notification from '#models/notification'
import TenantMembership from '#models/tenant_membership'
import { auditEventEmitter } from '#services/audit_event_emitter'
import { authzService } from '#services/authz/authz_service'
import { notificationService } from '#services/notifications/notification_service'
import { createCoreFacadeFactory } from '#services/plugins/core_facade_factory'
import { pluginCapabilityService } from '#services/plugins/plugin_capability_service'
import { allowEnabledPlugins } from '#services/plugins/plugin_hook_tenant_gate'
import { pluginPermissionGrantService } from '#services/plugins/plugin_permission_grant_service'
import { resourceProviderRegistry } from '#services/plugins/resource_provider_registry'

const PLUGIN_ID = 'wiki'
const OWNER_ID = 1
const OTHER_USER_ID = 2
const CAPABILITIES = [
  'core:service:users:read',
  'core:service:permissions:manage',
  'core:service:notifications:send',
  'core:service:resources:read',
  'core:hooks:define',
]
const MANIFEST: PluginManifest = {
  pluginId: PLUGIN_ID,
  packageName: '@plugins/wiki',
  version: '1.0.0',
  tier: 'C',
  requestedCapabilities: [],
  definedHooks: ['wiki:page.saved'],
  definedFilters: ['wiki:page.render'],
}
const GRANT = {
  userId: OTHER_USER_ID,
  ability: 'wiki.page.read',
  resource: { type: 'wiki.page', id: 1 },
}
const NOTIFICATION = {
  recipientId: OTHER_USER_ID,
  type: 'wiki.mention',
  title: 'Mention',
  body: 'Body',
  url: '/wiki/1',
  meta: { page: 1 },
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

  test('permissions.{method} only accepts abilities of the plugin')
    .with([{ method: 'grant' as const }, { method: 'revoke' as const }])
    .run(async ({ assert }, { method }) => {
      const query = stubMembership({ role: 'member' })
      const permissions = createFacades().permissions!
      const call = (ability: string): Promise<void> =>
        permissions[method]({ ...GRANT, ability, grantedBy: OWNER_ID })

      await assert.rejects(
        () => call('other.page.read'),
        'Ability "other.page.read" must be in namespace "wiki."'
      )
      await assert.rejects(
        () => call('wiki:read'),
        'Ability "wiki:read" is invalid. Ability IDs must use "." separators, not ":".'
      )
      assert.isFalse(query.called)
    })

  test('permissions.grant and revoke store and audit the change', async ({ assert }) => {
    stubMembership({ role: 'member' })
    const upsert = sandbox.stub(pluginPermissionGrantService, 'upsertGrant').resolves()
    const revoke = sandbox.stub(pluginPermissionGrantService, 'revokeGrant').resolves()
    const emit = sandbox.stub(auditEventEmitter, 'emit').resolves()
    const permissions = createFacades().permissions!

    await permissions.grant({ ...GRANT, grantedBy: OWNER_ID })
    await permissions.revoke(GRANT)

    const stored = {
      tenantId: 7,
      pluginId: PLUGIN_ID,
      userId: OTHER_USER_ID,
      ability: GRANT.ability,
      resourceType: 'wiki.page',
      resourceId: 1,
    }
    assert.deepEqual(upsert.firstCall.args[0], { ...stored, grantedBy: OWNER_ID })
    assert.deepEqual(revoke.firstCall.args[0], stored)
    assert.deepEqual(
      emit.args.map(([event]) => event.meta),
      [
        {
          event: 'plugin.authz.grant',
          ability: GRANT.ability,
          userId: OTHER_USER_ID,
          grantedBy: OWNER_ID,
        },
        { event: 'plugin.authz.revoke', ability: GRANT.ability, userId: OTHER_USER_ID },
      ]
    )
  })

  test('notifications.send and sendBatch deliver the same payload', async ({ assert }) => {
    const query = {
      where: sandbox.stub().returnsThis(),
      whereIn: sandbox.stub().resolves([{ userId: OTHER_USER_ID }]),
      first: sandbox.stub().resolves({ userId: OTHER_USER_ID }),
    }
    sandbox.stub(TenantMembership, 'query').returns(query as never)
    const send = sandbox.stub(notificationService, 'send').resolves(new Notification())
    const sendBatch = sandbox.stub(notificationService, 'sendBatch').resolves([new Notification()])
    const emit = sandbox.stub(auditEventEmitter, 'emit').resolves()
    const notifications = createFacades().notifications!

    await notifications.send(NOTIFICATION)
    await notifications.sendBatch([NOTIFICATION])

    const delivered = { ...NOTIFICATION, tenantId: 7, pluginId: PLUGIN_ID }
    assert.deepEqual(send.firstCall.args[0], delivered)
    assert.deepEqual(sendBatch.firstCall.args[0], [delivered])
    assert.deepEqual(
      emit.args.map(([event]) => event.meta),
      [
        { event: 'plugin.notification.sent', notificationType: 'wiki.mention' },
        { event: 'plugin.notification.batch_sent', count: 1 },
      ]
    )
  })

  const LISTENER_ID = 'preferences'
  const DELIVERY_CASES = [
    { name: 'delivered without a listener', delivered: [true, true] },
    {
      name: 'delivered when the listener agrees',
      listener: () => true,
      delivered: [true, true],
    },
    {
      name: 'suppressed one by one',
      listener: (_: unknown, { type }: { type: string }) => type !== 'wiki.mention',
      delivered: [false, true],
    },
    {
      name: 'delivered when the listener throws',
      listener: () => {
        throw new Error('preferences unavailable')
      },
      delivered: [true, true],
      logged: true,
    },
    {
      name: 'delivered when the listener answers nothing',
      listener: () => undefined,
      delivered: [true, true],
      logged: true,
    },
    {
      name: 'delivered when the plugin of the listener is not enabled for the tenant',
      listener: () => false,
      enabledFor: 8,
      delivered: [true, true],
    },
  ]

  test('notifications are {name}')
    .with(DELIVERY_CASES)
    .run(async ({ assert, cleanup }, { listener, enabledFor = 7, delivered, logged = false }) => {
      sandbox.stub(TenantMembership, 'query').returns({
        where: sandbox.stub().returnsThis(),
        whereIn: sandbox.stub().resolves([{ userId: OTHER_USER_ID }]),
        first: sandbox.stub().resolves({ userId: OTHER_USER_ID }),
      } as never)
      const create = sandbox.stub(Notification, 'create').resolves(new Notification())
      const emit = sandbox.stub(auditEventEmitter, 'emit')
      const log = sandbox.stub(console, 'error')
      const rollback = sandbox.stub().resolves()
      const tenantDb = {
        rollback,
        rawQuery: sandbox.stub().resolves({ rows: [{}] }),
        transaction: async (run?: (trx: unknown) => unknown) => (run ? run(tenantDb) : tenantDb),
      }
      const asked = sandbox.spy(listener ?? (() => true))
      sandbox.stub(pluginCapabilityService, 'canAccessDatabase').returns(true)
      if (listener) {
        hookRegistry.addFilter('notification:deliver', LISTENER_ID, asked as never)
      }
      hookRegistry.setTenantGate(
        async ({ tenantId, pluginIds }) => new Set(tenantId === enabledFor ? pluginIds : [])
      )
      cleanup(() => {
        hookRegistry.removeAllPluginHooks(LISTENER_ID)
        hookRegistry.setTenantGate(allowEnabledPlugins)
      })
      const context = createContext({ id: PLUGIN_ID, grantedCapabilities: CAPABILITIES })
      const notifications = createCoreFacadeFactory({
        pluginId: PLUGIN_ID,
        manifest: MANIFEST,
        deploymentGrantedCapabilities: new Set(CAPABILITIES),
      }).forRequest({ ...context, tenantDb }).notifications!
      const batch = [NOTIFICATION, { ...NOTIFICATION, type: 'wiki.reply' }]

      const single = await notifications.send(NOTIFICATION)
      const results = await notifications.sendBatch(batch)

      const statuses = delivered.map((sent) => ({ status: sent ? 'delivered' : 'suppressed' }))
      const count = delivered.filter(Boolean).length
      assert.deepEqual(single, statuses[0])
      assert.deepEqual(results, statuses)
      assert.equal(create.callCount, count + Number(delivered[0]))
      assert.deepEqual(
        emit.args.map(([{ meta }]) => meta?.event),
        [...(delivered[0] ? ['plugin.notification.sent'] : []), 'plugin.notification.batch_sent']
      )
      assert.equal(emit.lastCall.args[0].meta?.count, count)
      assert.equal(log.called, logged)
      // One question per notification
      assert.equal(asked.callCount, listener && enabledFor === 7 ? 3 : 0)
      if (asked.called) {
        const [deliver, request, listenerContext] = asked.firstCall.args as unknown[]
        assert.isTrue(deliver)
        assert.deepEqual(request, {
          tenantId: 7,
          recipientId: OTHER_USER_ID,
          type: 'wiki.mention',
        })
        assert.deepEqual(listenerContext, { tenantDb })
      }
    })

  test('notifications refuse a recipient outside the tenant', async ({ assert }) => {
    const query = {
      where: sandbox.stub().returnsThis(),
      whereIn: sandbox.stub().resolves([]),
      first: sandbox.stub().resolves(null),
    }
    sandbox.stub(TenantMembership, 'query').returns(query as never)
    const notifications = createFacades().notifications!

    await assert.rejects(
      () => notifications.send(NOTIFICATION),
      'Notification recipient must be a tenant member'
    )
    await assert.rejects(
      () => notifications.sendBatch([NOTIFICATION]),
      `Recipient ${OTHER_USER_ID} is not a tenant member`
    )
  })

  test('hooks only run when namespaced and declared', async ({ assert }) => {
    const outcome = { succeeded: 1, failed: 0 }
    const dispatch = sandbox.stub(hookRegistry, 'dispatchActionForTenant').resolves(outcome)
    const filter = sandbox.stub(hookRegistry, 'applyFiltersForTenant').resolves('filtered')
    const hooks = createFacades().hooks!

    await assert.rejects(
      () => hooks.dispatchAction('other:x'),
      'Hook "other:x" must be namespaced with "wiki:"'
    )
    await assert.rejects(
      () => hooks.applyFilters('other:x', 1),
      'Hook "other:x" must be namespaced with "wiki:"'
    )
    await assert.rejects(
      () => hooks.dispatchAction('wiki:page.render'),
      'Hook "wiki:page.render" is not declared in manifest.definedHooks'
    )
    await assert.rejects(
      () => hooks.applyFilters('wiki:page.saved', 1),
      'Hook "wiki:page.saved" is not declared in manifest.definedFilters'
    )
    assert.isFalse(dispatch.called)

    assert.deepEqual(await hooks.dispatchAction('wiki:page.saved', 1, 2), outcome)
    assert.deepEqual(dispatch.args, [[7, 'wiki:page.saved', 1, 2]])
    assert.equal(await hooks.applyFilters<unknown>('wiki:page.render', 'raw'), 'filtered')
    assert.deepEqual(filter.args, [[7, 'wiki:page.render', 'raw']])
  })

  /** Request of a public route. The visitor is signed in, but was not checked as a member. */
  function createPublicFacades(tenantId?: number): RequestScopedFacades {
    return createCoreFacadeFactory({
      pluginId: PLUGIN_ID,
      manifest: MANIFEST,
      deploymentGrantedCapabilities: new Set(CAPABILITIES),
    }).forRequest({
      tenantDb: tenantId ? {} : undefined,
      auth: { user: { id: OWNER_ID } },
      plugin: { id: PLUGIN_ID, tenantId, grantedCapabilities: CAPABILITIES },
    })
  }

  test('a public tenant route gets hooks and notifications for its tenant', async ({ assert }) => {
    const dispatch = sandbox
      .stub(hookRegistry, 'dispatchActionForTenant')
      .resolves({ succeeded: 0, failed: 0 })
    stubMembership({ role: 'member' })
    const send = sandbox.stub(notificationService, 'send').resolves(new Notification())
    sandbox.stub(auditEventEmitter, 'emit').resolves()
    const { hooks, notifications } = createPublicFacades(9)

    await hooks!.dispatchAction('wiki:page.saved')
    await notifications!.send(NOTIFICATION)

    assert.deepEqual(dispatch.args, [[9, 'wiki:page.saved']])
    assert.equal(send.firstCall.args[0].tenantId, 9)
  })

  test('a public tenant route is refused the services that need a user', async ({ assert }) => {
    const query = stubMembership({ role: 'member' })
    const { users, resources, permissions } = createPublicFacades(9)

    for (const call of [
      () => users!.findById(1),
      () => users!.findByIds([1]),
      () => users!.search('alice'),
      () => users!.currentUser(),
      () => resources!.resolve('wiki.page', 1),
      () => resources!.exists('wiki.page', 1),
      () => permissions!.check(1, 'wiki.page.read'),
      () => permissions!.require(1, 'wiki.page.read'),
      () => permissions!.grant({ ...GRANT, grantedBy: 1 }),
      () => permissions!.revoke(GRANT),
    ]) {
      await assert.rejects(call, PluginActorRequiredError)
    }
    assert.isFalse(query.called)
  })

  test('a tenantless public route gets no facade', ({ assert }) => {
    const { grantedCapabilities, hooks, notifications, users } = createPublicFacades()

    assert.equal(grantedCapabilities.size, 0)
    assert.isNull(hooks)
    assert.isNull(notifications)
    assert.isNull(users)
  })

  test('resources are resolved for the tenant and user of the request', async ({ assert }) => {
    const resolve = sandbox.stub(resourceProviderRegistry, 'resolve').resolves(null)
    const exists = sandbox.stub(resourceProviderRegistry, 'exists').resolves(true)
    const resources = createFacades().resources!

    assert.isNull(await resources.resolve('wiki.page', 1))
    assert.isTrue(await resources.exists('wiki.page', 1))

    const expected = ['wiki.page', 1, { tenantId: 7, userId: OWNER_ID, tenantDb: {} }]
    assert.deepEqual(resolve.firstCall.args as unknown[], expected)
    assert.deepEqual(exists.firstCall.args as unknown[], expected)
  })

  test('without a tenant reads are empty and writes throw', async ({ assert }) => {
    const ctx = createContext({ id: PLUGIN_ID, grantedCapabilities: CAPABILITIES })
    const facades = createCoreFacadeFactory({
      pluginId: PLUGIN_ID,
      manifest: MANIFEST,
      deploymentGrantedCapabilities: new Set(CAPABILITIES),
    }).forRequest(ctx)
    ctx.tenant = undefined

    assert.isNull(await facades.users!.findById(OWNER_ID))
    assert.deepEqual(await facades.users!.findByIds([OWNER_ID]), [])
    assert.deepEqual(await facades.users!.search('alice'), [])
    assert.isNull(await facades.resources!.resolve('wiki.page', 1))
    assert.isFalse(await facades.resources!.exists('wiki.page', 1))
    assert.isFalse(await facades.permissions!.check(OWNER_ID, 'wiki.page.read'))
    for (const write of [
      () => facades.permissions!.grant({ ...GRANT, grantedBy: OWNER_ID }),
      () => facades.permissions!.revoke(GRANT),
      () => facades.notifications!.send(NOTIFICATION),
      () => facades.notifications!.sendBatch([NOTIFICATION]),
    ]) {
      await assert.rejects(write, 'Tenant context is required')
    }
  })

  test('a facade kept from another request is refused', async ({ assert }) => {
    const { users, resources, permissions, notifications, hooks } = createFacades()
    sandbox.stub(HttpContext, 'get').returns({} as never)

    for (const call of [
      () => users!.findById(1),
      () => users!.findByIds([1]),
      () => users!.search('alice'),
      () => users!.currentUser(),
      () => resources!.resolve('wiki.page', 1),
      () => resources!.exists('wiki.page', 1),
      () => permissions!.check(1, 'wiki:invalid'),
      () => permissions!.grant({ ...GRANT, ability: 'wiki:invalid', grantedBy: 1 }),
      () => permissions!.revoke({ ...GRANT, ability: 'wiki:invalid' }),
      () => notifications!.send({ ...NOTIFICATION, type: 'invalid' }),
      () => notifications!.sendBatch([{ ...NOTIFICATION, type: 'invalid' }]),
      () => hooks!.dispatchAction('invalid'),
      () => hooks!.applyFilters('invalid', 1),
    ]) {
      await assert.rejects(call, StaleFacadeUsageError)
    }
  })
})
