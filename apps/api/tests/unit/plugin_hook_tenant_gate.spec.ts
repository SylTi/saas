import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import sinon from 'sinon'
import { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import { pluginEnablement } from '#services/plugins/plugin_enablement'
import { allowEnabledPlugins } from '#services/plugins/plugin_hook_tenant_gate'
import { createPluginStateService } from '#services/plugins/plugin_state_service'

const PLUGIN_IDS = ['shop', 'crm']

test.group('allowEnabledPlugins', (group) => {
  const sandbox = sinon.createSandbox()
  group.each.teardown(() => sandbox.restore())

  function stubEnabledPlugins(...enabledIds: string[]): sinon.SinonStub {
    return sandbox
      .stub(pluginEnablement, 'read')
      .callsFake(async (_client, _tenantId, pluginIds) => {
        const access = (pluginId: string) => ({
          enabled: enabledIds.includes(pluginId),
          tierGated: false,
          config: null,
        })
        return new Map(pluginIds.map((pluginId) => [pluginId, access(pluginId)]))
      })
  }

  /** The pool for other tenants. Returns the client that its transactions get */
  function stubLookupConnection(): { rawQuery: sinon.SinonStub; connection: sinon.SinonStub } {
    const rawQuery = sandbox.stub().resolves()
    const trx = { rawQuery, connection: sandbox.stub(db, 'connection') }
    trx.connection.returns({
      transaction: (callback: (client: unknown) => unknown) => callback(trx),
    } as never)
    return trx
  }

  function assertBoundTo(assert: Assert, rawQuery: sinon.SinonStub, tenantId: number): void {
    assert.deepEqual(rawQuery.args, [
      ["SELECT set_config('app.tenant_id', ?, true)", [String(tenantId)]],
      ["SELECT set_config('app.user_id', ?, true)", ['0']],
    ])
  }

  function stubRequest(tenantId: number): { after: sinon.SinonStub; isCompleted: boolean } {
    const tenantDb = { isCompleted: false, after: sandbox.stub() }
    sandbox.stub(HttpContext, 'get').returns({ tenant: { id: tenantId }, tenantDb } as never)
    return tenantDb
  }

  /** Run what the transaction does when it ends */
  function endTransaction(trx: ReturnType<typeof stubRequest>, event: 'commit' | 'rollback'): void {
    trx.isCompleted = true
    trx.after.args.filter(([name]) => name === event).forEach(([, callback]) => callback())
  }

  test('a plugin hook reads all plugins at once, in the transaction of the request', async ({
    assert,
  }) => {
    const tenantDb = stubRequest(7)
    const query = stubEnabledPlugins('crm')
    const lookup = stubLookupConnection()

    const allowed = await allowEnabledPlugins({
      hookName: 'chat:escalated',
      tenantId: 7,
      pluginIds: PLUGIN_IDS,
    })

    assert.deepEqual([...allowed!], ['crm'])
    assert.isTrue(query.calledOnce)
    assert.strictEqual(query.firstCall.args[0], tenantDb)
    assert.deepEqual(query.firstCall.args.slice(1), [7, PLUGIN_IDS])
    assert.isFalse(lookup.connection.called)
  })

  test('a hook for another tenant than the request uses the separate pool', async ({ assert }) => {
    stubRequest(7)
    const query = stubEnabledPlugins()
    const lookup = stubLookupConnection()

    await allowEnabledPlugins({ hookName: 'chat:escalated', tenantId: 8, pluginIds: PLUGIN_IDS })

    assertBoundTo(assert, lookup.rawQuery, 8)
    assert.strictEqual(query.firstCall.args[0], lookup)
  })

  test('a core action is checked once the request commits', async ({ assert }) => {
    const trx = stubRequest(7)
    const query = stubEnabledPlugins('shop')
    stubLookupConnection()

    const pending = allowEnabledPlugins({
      hookName: 'team:updated',
      tenantId: 7,
      pluginIds: PLUGIN_IDS,
    })
    await new Promise((resolve) => setImmediate(resolve))
    assert.isFalse(query.called)

    endTransaction(trx, 'commit')
    assert.deepEqual([...(await pending)!], ['shop'])
    assert.isTrue(query.calledOnce)
  })

  test('a core action of a request that is rolled back reaches no plugin', async ({ assert }) => {
    const trx = stubRequest(7)
    const query = stubEnabledPlugins('shop')

    const pending = allowEnabledPlugins({
      hookName: 'team:updated',
      tenantId: 7,
      pluginIds: PLUGIN_IDS,
    })
    endTransaction(trx, 'rollback')

    assert.isNull(await pending)
    assert.isFalse(query.called)
  })

  test('the deletion of a tenant reaches every plugin', async ({ assert }) => {
    const query = stubEnabledPlugins()

    const allowed = await allowEnabledPlugins({
      hookName: 'team:deleted',
      tenantId: 7,
      pluginIds: PLUGIN_IDS,
    })

    assert.deepEqual([...allowed!], PLUGIN_IDS)
    assert.isFalse(query.called)
  })

  test('a plugin can ask about its own state, for any tenant', async ({ assert }) => {
    const query = stubEnabledPlugins('shop')
    const lookup = stubLookupConnection()

    assert.isTrue(await createPluginStateService('shop').isEnabledForTenant(8))
    assertBoundTo(assert, lookup.rawQuery, 8)
    assert.isFalse(await createPluginStateService('crm').isEnabledForTenant(8))
    assert.deepEqual(query.firstCall.args.slice(1), [8, ['shop']])
  })

  test('a plugin is enabled for no invalid tenant', async ({ assert }) => {
    const query = stubEnabledPlugins('shop')

    for (const tenantId of [0, -1, 1.5, Number.NaN]) {
      assert.isFalse(await createPluginStateService('shop').isEnabledForTenant(tenantId))
    }
    assert.isFalse(query.called)
  })
})
