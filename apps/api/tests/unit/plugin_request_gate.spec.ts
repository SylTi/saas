import { test } from '@japa/runner'
import sinon from 'sinon'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import { pluginRegistry, type PluginManifest } from '@saas/plugins-core'
import PluginEnforcementMiddleware from '#middleware/plugin_enforcement_middleware'
import PluginPublicEnforcementMiddleware from '#middleware/plugin_public_enforcement_middleware'
import { pluginEnablement } from '#services/plugins/plugin_enablement'

const MANIFEST: PluginManifest = {
  pluginId: 'calendar',
  packageName: '@plugins/calendar',
  version: '1.0.0',
  tier: 'C',
  requestedCapabilities: [],
  features: { booking: { defaultEnabled: true }, export: { defaultEnabled: false } },
}
const DISABLED = {
  error: 'PluginDisabled',
  message: 'Plugin "calendar" is not enabled for this tenant',
}
const MIDDLEWARES = [
  { name: 'authenticated', Middleware: PluginEnforcementMiddleware },
  { name: 'public', Middleware: PluginPublicEnforcementMiddleware },
]

type Reply = { status: number; body: unknown }

function createCtx(name = 'authenticated'): { ctx: HttpContext; replies: Reply[] } {
  const replies: Reply[] = []
  const reply =
    (status: number) =>
    (body: unknown): void => {
      replies.push({ status, body })
    }
  const ctx = {
    // Public routes have no tenant context: their middleware opens the transaction
    ...(name === 'public' ? {} : { tenant: { id: 7 }, tenantDb: {} }),
    request: {
      param: (key: string) => (key === 'tenantId' ? '7' : undefined),
      header: () => undefined,
      cookie: () => undefined,
    },
    response: {
      badRequest: reply(400),
      forbidden: reply(403),
      notFound: reply(404),
      internalServerError: reply(500),
      serviceUnavailable: reply(503),
    },
  }
  return { ctx: ctx as unknown as HttpContext, replies }
}

for (const { name, Middleware } of MIDDLEWARES) {
  test.group(`Plugin request gate: ${name} routes`, (group) => {
    const sandbox = sinon.createSandbox()

    group.each.teardown(() => sandbox.restore())

    function stubPlugin(status: string | null): void {
      const plugin = status && { manifest: MANIFEST, status, grantedCapabilities: ['app:routes'] }
      sandbox.stub(pluginRegistry, 'get').returns((plugin ?? undefined) as never)
    }

    function stubAccess(readOne: sinon.SinonStub): void {
      sandbox.stub(pluginEnablement, 'readOne').callsFake(readOne)
      sandbox
        .stub(db, 'transaction')
        .callsFake((async (callback: (trx: unknown) => Promise<unknown>) =>
          callback({ rawQuery: sandbox.stub().resolves({ rows: [] }) })) as never)
    }

    test('answers 500 without a plugin id', async ({ assert }) => {
      const { ctx, replies } = createCtx(name)
      const next = sandbox.stub().resolves()

      await new Middleware().handle(ctx, next, {})

      assert.deepEqual(replies, [
        {
          status: 500,
          body: {
            error: 'PluginEnforcementError',
            message: 'Plugin ID not specified in middleware options',
          },
        },
      ])
      assert.isFalse(next.called)
    })

    test('refuses a plugin that is {$self}')
      .with(['unregistered', 'quarantined', 'pending', 'booting', 'disabled'])
      .run(async ({ assert }, status) => {
        stubPlugin(status === 'unregistered' ? null : status)
        const { ctx, replies } = createCtx(name)
        const next = sandbox.stub().resolves()

        await new Middleware().handle(ctx, next, { guards: ['calendar'] })

        const notActive = {
          status: 503,
          body: {
            error: 'PluginNotActive',
            message: `Plugin "calendar" is not active (status: ${status})`,
          },
        }
        const expected: Record<string, Reply> = {
          unregistered: {
            status: 404,
            body: { error: 'PluginNotFound', message: 'Plugin "calendar" is not registered' },
          },
          quarantined: {
            status: 503,
            body: {
              error: 'PluginQuarantined',
              message: 'Plugin "calendar" is currently unavailable',
            },
          },
        }
        assert.deepEqual(replies, [expected[status] ?? notActive])
        assert.isFalse(next.called)
        assert.isUndefined(ctx.plugin)
      })

    test('answers PluginDisabled when the plugin is {name}')
      .with([
        {
          name: 'disabled by its state',
          load: () => sinon.stub().resolves({ enabled: false, tierGated: false, config: null }),
        },
        {
          name: 'not included in the tier of the tenant',
          load: () => sinon.stub().resolves({ enabled: false, tierGated: true, config: null }),
        },
        {
          name: 'stored in a table that does not exist yet',
          load: () =>
            sinon.stub().rejects(new Error('x - relation "plugin_states" does not exist')),
        },
      ])
      .run(async ({ assert }, { load }) => {
        stubPlugin('active')
        stubAccess(load())
        const { ctx, replies } = createCtx(name)
        const next = sandbox.stub().resolves()

        await new Middleware().handle(ctx, next, { guards: ['calendar'] })

        assert.deepEqual(replies, [{ status: 403, body: DISABLED }])
        assert.isFalse(next.called)
        assert.isUndefined(ctx.plugin)
      })

    test('lets other database errors through', async ({ assert }) => {
      stubPlugin('active')
      stubAccess(sandbox.stub().rejects(new Error('connection lost')))
      const { ctx, replies } = createCtx(name)

      await assert.rejects(
        () => new Middleware().handle(ctx, sandbox.stub(), { guards: ['calendar'] }),
        'connection lost'
      )
      assert.lengthOf(replies, 0)
    })

    test('names the first disabled feature', async ({ assert }) => {
      stubPlugin('active')
      stubAccess(sandbox.stub().resolves({ enabled: true, tierGated: false, config: null }))
      const { ctx, replies } = createCtx(name)
      const next = sandbox.stub().resolves()

      await new Middleware().handle(ctx, next, {
        guards: ['calendar'],
        requiredFeatures: ['booking', 'export', 'unknown'],
      })

      assert.deepEqual(replies, [
        {
          status: 403,
          body: {
            error: 'E_FEATURE_DISABLED',
            message: 'Feature export is disabled for this tenant',
          },
        },
      ])
      assert.isFalse(next.called)
    })

    test('admits an enabled plugin and exposes it to the handler', async ({ assert }) => {
      stubPlugin('active')
      stubAccess(sandbox.stub().resolves({ enabled: true, tierGated: true, config: null }))
      const { ctx, replies } = createCtx(name)
      const next = sandbox.stub().resolves()

      await new Middleware().handle(ctx, next, {
        guards: ['calendar'],
        requiredFeatures: ['booking'],
      })

      assert.isTrue(next.calledOnce)
      assert.lengthOf(replies, 0)
      assert.deepEqual(ctx.plugin as unknown, {
        id: 'calendar',
        manifest: MANIFEST,
        state: { config: null },
        grantedCapabilities: ['app:routes'],
        ...(name === 'public' ? { tenantId: 7 } : {}),
      })
    })
  })
}

test.group('Plugin request gate: tenant of authenticated routes', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.teardown(() => sandbox.restore())

  test('requires the tenant, then its database client', async ({ assert }) => {
    sandbox
      .stub(pluginRegistry, 'get')
      .returns({ manifest: MANIFEST, status: 'active', grantedCapabilities: [] } as never)
    const { ctx, replies } = createCtx()
    const next = sandbox.stub().resolves()
    const options = { guards: ['calendar'] }

    ctx.tenantDb = undefined
    await new PluginEnforcementMiddleware().handle(ctx, next, options)
    ctx.tenant = undefined
    await new PluginEnforcementMiddleware().handle(ctx, next, options)

    assert.deepEqual(replies, [
      {
        status: 500,
        body: { error: 'DatabaseError', message: 'Tenant database context not available' },
      },
      {
        status: 400,
        body: {
          error: 'TenantRequired',
          message: 'Tenant context is required for plugin routes',
        },
      },
    ])
    assert.isFalse(next.called)
  })
})
