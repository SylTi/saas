import { test } from '@japa/runner'
import sinon from 'sinon'
import type { HttpContext } from '@adonisjs/core/http'
import { pluginRegistry, type PluginManifest, type PluginStatus } from '@saas/plugins-core'
import { AUDIT_EVENT_TYPES } from '@saas/shared'
import PluginsController from '#controllers/plugins_controller'
import PluginState from '#models/plugin_state'
import { auditEventEmitter } from '#services/audit_event_emitter'
import { pluginEnablement, type PluginAccess } from '#services/plugins/plugin_enablement'

const MANIFEST: PluginManifest = {
  pluginId: 'wiki',
  packageName: '@plugins/wiki',
  version: '1.2.0',
  tier: 'B',
  displayName: 'Wiki',
  description: 'Pages',
  requestedCapabilities: [],
}

type Reply = { status: number; body: unknown }

test.group('PluginsController', (group) => {
  const sandbox = sinon.createSandbox()
  let emit: sinon.SinonStub
  let readAccess: sinon.SinonStub

  group.each.setup(() => {
    emit = sandbox.stub(auditEventEmitter, 'emit').resolves()
    readAccess = sandbox.stub(pluginEnablement, 'readOne')
    stubAccess({ enabled: true, tierGated: false, config: null })
  })
  group.each.teardown(() => sandbox.restore())

  function createCtx(
    role: string,
    payload: Record<string, unknown> = {}
  ): { ctx: HttpContext; replies: Reply[]; rawQuery: sinon.SinonStub } {
    const replies: Reply[] = []
    const reply =
      (status: number) =>
      (body: unknown): void => {
        replies.push({ status, body })
      }
    const rawQuery = sandbox.stub().resolves()
    const ctx = {
      params: { pluginId: 'wiki' },
      tenant: { id: 7, membership: { userId: 1, role } },
      tenantDb: { rawQuery },
      auth: { user: { id: 1 } },
      request: {
        header: () => undefined,
        ip: () => '127.0.0.1',
        body: () => payload,
        // Without explicit data, the framework validates more than the body
        validateUsing: async (_validator: unknown, options?: { data?: unknown }) =>
          options?.data ?? { ...payload, params: {}, headers: {}, cookies: {} },
      },
      response: {
        json: reply(200),
        badRequest: reply(400),
        forbidden: reply(403),
        notFound: reply(404),
        conflict: reply(409),
        unprocessableEntity: reply(422),
      },
    }
    return { ctx: ctx as unknown as HttpContext, replies, rawQuery }
  }

  function stubAccess(access: PluginAccess): void {
    readAccess.resolves(access)
  }

  function stubPlugin(status: PluginStatus | null): void {
    const plugin = status && { manifest: MANIFEST, status, grantedCapabilities: [] }
    sandbox.stub(pluginRegistry, 'get').returns(plugin ?? undefined)
  }

  function stubState(state: object | null, updatedRows = 1): sinon.SinonStub {
    const query = {
      where: sandbox.stub().returnsThis(),
      forUpdate: sandbox.stub().returnsThis(),
      first: sandbox.stub().resolves(state),
      update: sandbox.stub().resolves([updatedRows]),
    }
    return sandbox.stub(PluginState, 'query').returns(query as never)
  }

  test('index lists the registered plugins', async ({ assert }) => {
    sandbox
      .stub(pluginRegistry, 'getAll')
      .returns([{ manifest: MANIFEST, status: 'active', grantedCapabilities: ['app:routes'] }])
    const { ctx, replies } = createCtx('viewer')

    await new PluginsController().index(ctx)

    const { pluginId, displayName, description, version, tier } = MANIFEST
    assert.deepEqual(replies, [
      {
        status: 200,
        body: { data: [{ pluginId, displayName, description, version, tier, status: 'active' }] },
      },
    ])
  })

  test('status shows the redacted config to managers only ({role})')
    .with([
      { role: 'owner', config: { apiKey: '[REDACTED]', region: 'eu' } },
      { role: 'admin', config: { apiKey: '[REDACTED]', region: 'eu' } },
      { role: 'member', config: undefined },
      { role: 'viewer', config: undefined },
    ])
    .run(async ({ assert }, { role, config }) => {
      stubPlugin('active')
      stubState({ enabled: true, installedAt: 'then', config: { apiKey: 'secret', region: 'eu' } })
      const { ctx, replies } = createCtx(role)

      await new PluginsController().status(ctx)

      assert.deepEqual(replies, [
        {
          status: 200,
          body: {
            data: {
              pluginId: 'wiki',
              enabled: true,
              managedByPlan: false,
              version: '1.2.0',
              installedAt: 'then',
              config,
            },
          },
        },
      ])
    })

  test('{action} is refused to {role}')
    .with(
      (['enable', 'disable', 'updateConfig'] as const).flatMap((action) =>
        ['member', 'viewer'].map((role) => ({ action, role }))
      )
    )
    .run(async ({ assert }, { action, role }) => {
      stubPlugin(null)
      const query = stubState(null)
      const { ctx, replies, rawQuery } = createCtx(role)

      await new PluginsController()[action](ctx)

      assert.deepEqual(replies, [
        {
          status: 403,
          body: {
            error: 'Forbidden',
            message: 'Only tenant owners and admins can manage plugins',
          },
        },
      ])
      assert.isFalse(query.called || rawQuery.called || emit.called)
    })

  test('{$self} answers 404 for an unregistered plugin')
    .with(['status', 'enable', 'disable'] as const)
    .run(async ({ assert }, action) => {
      stubPlugin(null)
      const query = stubState(null)
      const { ctx, replies, rawQuery } = createCtx('owner')

      await new PluginsController()[action](ctx)

      assert.deepEqual(replies, [
        {
          status: 404,
          body: { error: 'PluginNotFound', message: 'Plugin "wiki" is not registered' },
        },
      ])
      assert.isFalse(query.called || rawQuery.called || emit.called)
    })

  test('enable refuses a plugin that is not active', async ({ assert }) => {
    stubPlugin('quarantined')
    const { ctx, replies, rawQuery } = createCtx('admin')

    await new PluginsController().enable(ctx)

    assert.deepEqual(replies, [
      {
        status: 400,
        body: {
          error: 'PluginNotActive',
          message: 'Plugin "wiki" is not active (status: quarantined)',
        },
      },
    ])
    assert.isFalse(rawQuery.called)
  })

  test('enable stores the state and audits it', async ({ assert }) => {
    stubPlugin('active')
    const { ctx, replies, rawQuery } = createCtx('admin')

    await new PluginsController().enable(ctx)

    assert.deepEqual(rawQuery.firstCall.args[1].slice(0, 3), [7, 'wiki', '1.2.0'])
    assert.equal(emit.firstCall.args[0].type, AUDIT_EVENT_TYPES.PLUGIN_ENABLE)
    assert.deepEqual(replies, [
      {
        status: 200,
        body: {
          data: {
            pluginId: 'wiki',
            enabled: true,
            message: 'Plugin "wiki" enabled successfully',
          },
        },
      },
    ])
  })

  test('disable is audited only when a state changed ({updatedRows})')
    .with([{ updatedRows: 1 }, { updatedRows: 0 }])
    .run(async ({ assert }, { updatedRows }) => {
      stubPlugin('quarantined')
      stubState(null, updatedRows)
      const { ctx, replies } = createCtx('owner')

      await new PluginsController().disable(ctx)

      assert.equal(emit.callCount, updatedRows)
      assert.deepEqual(replies, [
        {
          status: 200,
          body: {
            data: {
              pluginId: 'wiki',
              enabled: false,
              message: 'Plugin "wiki" disabled successfully',
            },
          },
        },
      ])
    })

  test('status reports whether the plugin is enabled, which a tier may decide', async ({
    assert,
  }) => {
    stubPlugin('active')
    stubState({ enabled: true, installedAt: 'then', config: null })
    stubAccess({ enabled: false, tierGated: true, config: null })
    const { ctx, replies } = createCtx('member')

    await new PluginsController().status(ctx)

    assert.deepEqual(readAccess.firstCall.args, [ctx.tenantDb, 7, 'wiki'])
    const { data } = replies[0].body as { data: { enabled: boolean; managedByPlan: boolean } }
    assert.isFalse(data.enabled)
    assert.isTrue(data.managedByPlan)
  })

  test('{action} is refused for a plugin that a tier includes')
    .with([{ action: 'enable' as const }, { action: 'disable' as const }])
    .run(async ({ assert }, { action }) => {
      stubPlugin('active')
      const query = stubState(null)
      stubAccess({ enabled: false, tierGated: true, config: null })
      const { ctx, replies, rawQuery } = createCtx('owner')

      await new PluginsController()[action](ctx)

      assert.deepEqual(replies, [
        {
          status: 409,
          body: {
            error: 'PluginManagedByPlan',
            message:
              'Plugin "wiki" comes with subscription plans: the plan of this workspace decides whether it is enabled',
          },
        },
      ])
      assert.isFalse(rawQuery.called)
      assert.isFalse(query.called)
      assert.isFalse(emit.called)
    })

  test('updateConfig creates the state of a plugin that the tier enables', async ({ assert }) => {
    stubPlugin('active')
    const save = sandbox.stub().resolves()
    const created = { config: null, useTransaction: sandbox.stub().returns({ save }) }
    const first = sandbox.stub()
    first.onFirstCall().resolves(null)
    first.onSecondCall().resolves(created)
    const lock = {
      where: sandbox.stub().returnsThis(),
      forUpdate: sandbox.stub().returnsThis(),
      first,
    }
    sandbox.stub(PluginState, 'query').returns(lock as never)
    stubAccess({ enabled: true, tierGated: true, config: null })
    const { ctx, replies, rawQuery } = createCtx('owner', { region: 'eu' })

    await new PluginsController().updateConfig(ctx)

    assert.match(rawQuery.firstCall.args[0], /ON CONFLICT \(tenant_id, plugin_id\) DO NOTHING/)
    assert.deepEqual(rawQuery.firstCall.args[1], [7, 'wiki', '1.2.0'])
    assert.isTrue(save.calledOnce)
    assert.deepEqual(created.config, { region: 'eu' })
    assert.equal(replies[0].status, 200)
  })

  test('updateConfig answers 404 when the plugin is not installed', async ({ assert }) => {
    stubPlugin('active')
    stubState(null)
    stubAccess({ enabled: false, tierGated: false, config: null })
    const { ctx, replies } = createCtx('owner')

    await new PluginsController().updateConfig(ctx)

    assert.deepEqual(replies, [
      {
        status: 404,
        body: {
          error: 'PluginNotInstalled',
          message: 'Plugin "wiki" is not installed for this tenant',
        },
      },
    ])
  })

  test('updateConfig keeps redacted secrets and audits the changed keys', async ({ assert }) => {
    const save = sandbox.stub().resolves()
    const state = {
      config: { apiKey: 'secret', region: 'eu' },
      useTransaction: sandbox.stub().returns({ save }),
    }
    stubState(state)
    const { ctx, replies } = createCtx('owner', { apiKey: '[REDACTED]', region: 'us' })

    await new PluginsController().updateConfig(ctx)

    assert.isTrue(save.calledOnce)
    assert.deepEqual(state.config, { apiKey: 'secret', region: 'us' })
    assert.deepEqual(emit.firstCall.args[0].meta, { changedKeys: ['region'] })
    assert.deepEqual(replies, [
      {
        status: 200,
        body: {
          data: {
            pluginId: 'wiki',
            config: { apiKey: '[REDACTED]', region: 'us' },
            message: 'Plugin config updated successfully',
          },
        },
      },
    ])
  })

  test('updateConfig rejects a config over the size limit', async ({ assert }) => {
    stubState({ config: null })
    const { ctx, replies } = createCtx('owner', { text: 'x'.repeat(70 * 1024) })

    await new PluginsController().updateConfig(ctx)

    assert.equal(replies[0].status, 422)
    assert.equal((replies[0].body as { error: string }).error, 'ValidationError')
    assert.isFalse(emit.called)
  })
})
