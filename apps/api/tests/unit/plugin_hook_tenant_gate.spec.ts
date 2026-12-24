import { test } from '@japa/runner'
import sinon from 'sinon'
import { HttpContext } from '@adonisjs/core/http'
import PluginState from '#models/plugin_state'
import { allowEnabledPlugins } from '#services/plugins/plugin_hook_tenant_gate'
import { createPluginStateService } from '#services/plugins/plugin_state_service'
import { systemOps } from '#services/system_operation_service'

const PLUGIN_IDS = ['shop', 'crm']

test.group('allowEnabledPlugins', (group) => {
  const sandbox = sinon.createSandbox()
  group.each.teardown(() => sandbox.restore())

  function stubEnabledPlugins(...pluginIds: string[]): sinon.SinonStub {
    const query = {
      select: sandbox.stub().returnsThis(),
      where: sandbox.stub().returnsThis(),
      whereIn: sandbox.stub().resolves(pluginIds.map((pluginId) => ({ pluginId }))),
    }
    return sandbox.stub(PluginState, 'query').returns(query as never)
  }

  function stubTenantContext(): sinon.SinonStub {
    return sandbox
      .stub(systemOps, 'withTenantContext')
      .callsFake((_tenantId, callback) => callback({} as never))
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
    const withTenantContext = stubTenantContext()

    const allowed = await allowEnabledPlugins({
      hookName: 'chat:escalated',
      tenantId: 7,
      pluginIds: PLUGIN_IDS,
    })

    assert.deepEqual([...allowed!], ['crm'])
    assert.isTrue(query.calledOnce)
    assert.strictEqual(query.firstCall.args[0].client, tenantDb)
    assert.isFalse(withTenantContext.called)
  })

  test('a hook for another tenant than the request opens the context of that tenant', async ({
    assert,
  }) => {
    stubRequest(7)
    stubEnabledPlugins()
    const withTenantContext = stubTenantContext()

    await allowEnabledPlugins({ hookName: 'chat:escalated', tenantId: 8, pluginIds: PLUGIN_IDS })

    assert.equal(withTenantContext.firstCall.args[0], 8)
  })

  test('a core action is checked once the request commits', async ({ assert }) => {
    const trx = stubRequest(7)
    const query = stubEnabledPlugins('shop')
    stubTenantContext()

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
    const withTenantContext = stubTenantContext()

    assert.isTrue(await createPluginStateService('shop').isEnabledForTenant(8))
    assert.isFalse(await createPluginStateService('crm').isEnabledForTenant(8))
    assert.equal(withTenantContext.firstCall.args[0], 8)
    assert.deepEqual(query.firstCall.returnValue.whereIn.firstCall.args, ['plugin_id', ['shop']])
  })

  test('a plugin is enabled for no invalid tenant', async ({ assert }) => {
    const query = stubEnabledPlugins('shop')

    for (const tenantId of [0, -1, 1.5, Number.NaN]) {
      assert.isFalse(await createPluginStateService('shop').isEnabledForTenant(tenantId))
    }
    assert.isFalse(query.called)
  })
})
