import { test } from '@japa/runner'
import sinon from 'sinon'
import { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import type { HookListenerContext } from '@saas/plugins-core'
import { pluginCapabilityService } from '#services/plugins/plugin_capability_service'
import { connectListeners, dispatchForTenant } from '#services/plugins/plugin_hook_connection'
import { settleDispatches } from '#utils/rls_transaction'

const TENANT_ID = 7

interface FakeTransaction {
  isCompleted: boolean
  rawQuery: sinon.SinonStub
  transaction: (run: (trx: FakeTransaction) => unknown) => Promise<unknown>
  savepoints: FakeTransaction[]
}

function createTransaction(): FakeTransaction {
  const savepoints: FakeTransaction[] = []
  return {
    isCompleted: false,
    rawQuery: sinon.stub().resolves({ rows: [{}] }),
    savepoints,
    transaction: async (run) => {
      savepoints.push(createTransaction())
      return run(savepoints[savepoints.length - 1])
    },
  }
}

test.group('Plugin hook connection', (group) => {
  const sandbox = sinon.createSandbox()
  let pool: sinon.SinonStub
  let ownTransaction: FakeTransaction

  group.each.setup(() => {
    ownTransaction = createTransaction()
    pool = sandbox
      .stub(db, 'transaction')
      .callsFake(((run: (trx: unknown) => unknown) => run(ownTransaction)) as never)
    sandbox
      .stub(pluginCapabilityService, 'canAccessDatabase')
      .callsFake((pluginId) => pluginId !== 'no-database')
  })
  group.each.teardown(() => sandbox.restore())

  /** The context each listener of a dispatch gets */
  async function connect(
    hookName: string,
    tenantId: number | null,
    listeners = [{ pluginId: 'shop', tenantless: false }]
  ): Promise<HookListenerContext[]> {
    return connectListeners({ hookName, tenantId, listeners }, async (runListener) => {
      const contexts: HookListenerContext[] = []
      for (const listener of listeners) {
        await runListener(listener, async (context) => {
          contexts.push(context)
        })
      }
      return contexts
    })
  }

  test('each listener gets a savepoint of the request of its tenant', async ({ assert }) => {
    const tenantDb = createTransaction()
    sandbox.stub(HttpContext, 'get').returns({ tenant: { id: TENANT_ID }, tenantDb } as never)
    const shop = { pluginId: 'shop', tenantless: false }

    const contexts = await connect('chat:escalated', TENANT_ID, [shop, shop])

    assert.lengthOf(tenantDb.savepoints, 2)
    assert.strictEqual(contexts[0].tenantDb, tenantDb.savepoints[0])
    assert.strictEqual(contexts[1].tenantDb, tenantDb.savepoints[1])
    assert.isFalse(pool.called)
  })

  test('there is no client {title}')
    .with([
      { title: 'for an event without a tenant', tenantId: null },
      { title: 'for another tenant than the request', tenantId: 8 },
      { title: 'without a database capability', pluginId: 'no-database' },
      { title: 'for a tenantless listener', tenantless: true },
    ])
    .run(async ({ assert }, options) => {
      const { tenantId = TENANT_ID, pluginId = 'shop', tenantless = false } = options
      const tenantDb = createTransaction()
      sandbox.stub(HttpContext, 'get').returns({ tenant: { id: TENANT_ID }, tenantDb } as never)

      const contexts = await connect('chat:escalated', tenantId, [{ pluginId, tenantless }])

      assert.deepEqual(contexts, [{}])
      assert.lengthOf(tenantDb.savepoints, 0)
      assert.isFalse(pool.called)
    })

  test('the listeners of a core action share one transaction, opened when needed', async ({
    assert,
  }) => {
    const shop = { pluginId: 'shop', tenantless: false }

    await connect('team:updated', TENANT_ID, [{ pluginId: 'no-database', tenantless: false }])
    assert.isFalse(pool.called)

    const contexts = await connect('team:updated', TENANT_ID, [shop, shop])
    assert.isTrue(pool.calledOnce)
    assert.strictEqual(contexts[1].tenantDb, ownTransaction.savepoints[1])
    // The tenant without an acting user, never the system
    assert.include(ownTransaction.rawQuery.firstCall.args[0], "set_config('app.user_id', '', true)")
    assert.deepEqual(ownTransaction.rawQuery.firstCall.args[1], [String(TENANT_ID)])
  })

  test('the end of a route or job waits for the dispatches in progress', async ({ assert }) => {
    const tenantDb = createTransaction()
    const steps: string[] = []
    const dispatch = async (): Promise<void> => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      steps.push('dispatched')
      throw new Error('boom')
    }

    const running = dispatchForTenant({ tenantId: TENANT_ID, tenantDb }, dispatch)
    running.catch(() => {})
    await settleDispatches(tenantDb)
    steps.push('settled')

    assert.deepEqual(steps, ['dispatched', 'settled'])
    await settleDispatches(undefined)
  })
})
