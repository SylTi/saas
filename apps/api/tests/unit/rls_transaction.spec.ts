import { test } from '@japa/runner'
import sinon from 'sinon'
import { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import {
  currentRlsTransaction,
  followNestedTransactions,
  runAfterTransaction,
  runDetachedFromRequest,
  runInRlsTransaction,
  runInTenantSavepoint,
} from '#utils/rls_transaction'

interface FakeTransaction {
  isCompleted: boolean
  rawQuery: sinon.SinonStub
  transaction: sinon.SinonStub
  after: sinon.SinonStub
}

/**
 * Transaction whose savepoints run on `child`.
 */
function createTransaction(child?: FakeTransaction): FakeTransaction {
  return {
    isCompleted: false,
    rawQuery: sinon.stub().resolves({ rows: [{ user_id: '7', tenant_id: null }] }),
    transaction: sinon.stub().callsFake((callback: (trx: unknown) => unknown) => callback(child)),
    after: sinon.stub(),
  }
}

function asClient(trx: FakeTransaction): TransactionClientContract {
  return trx as unknown as TransactionClientContract
}

const noContext = async (): Promise<void> => {}

test.group('RLS transaction', (group) => {
  const sandbox = sinon.createSandbox()
  group.each.teardown(() => sandbox.restore())

  function stubPool(trx: FakeTransaction): sinon.SinonStub {
    return sandbox
      .stub(db, 'transaction')
      .callsFake(((callback: (client: unknown) => unknown) => callback(trx)) as never)
  }

  function stubRequest(context: { tenantDb?: FakeTransaction; authDb?: FakeTransaction }): void {
    sandbox.stub(HttpContext, 'get').returns(context as never)
  }

  test('opens a pooled transaction outside a request', async ({ assert }) => {
    const trx = createTransaction()
    const pool = stubPool(trx)

    const active = await runInRlsTransaction(noContext, async () => currentRlsTransaction())

    assert.isTrue(pool.calledOnce)
    assert.strictEqual(active, asClient(trx))
    assert.isUndefined(currentRlsTransaction())
  })

  test('uses a savepoint of the request transaction instead of a second connection', async ({
    assert,
  }) => {
    const savepoint = createTransaction()
    const pool = stubPool(createTransaction())
    stubRequest({ authDb: createTransaction(savepoint) })

    const received = await runInRlsTransaction(noContext, async (trx) => trx)

    assert.isTrue(pool.notCalled)
    assert.strictEqual(received, asClient(savepoint))
  })

  test('puts the previous RLS context back after the callback', async ({ assert }) => {
    const savepoint = createTransaction()
    stubRequest({ authDb: createTransaction(savepoint) })
    const callback = sandbox.stub().resolves('done')

    const result = await runInRlsTransaction(noContext, callback)

    const [sql, bindings] = savepoint.rawQuery.lastCall.args
    assert.equal(result, 'done')
    assert.include(sql, "set_config('app.user_id'")
    assert.deepEqual(bindings, ['7', ''])
    assert.isTrue(savepoint.rawQuery.lastCall.calledAfter(callback.firstCall))
  })

  test('nested calls use a savepoint of the innermost transaction', async ({ assert }) => {
    const inner = createTransaction()
    const outer = createTransaction(inner)
    const requestTrx = createTransaction(outer)
    stubRequest({ tenantDb: requestTrx })

    const received = await runInRlsTransaction(noContext, () =>
      runInRlsTransaction(noContext, async (trx) => trx)
    )

    assert.strictEqual(received, asClient(inner))
    assert.isTrue(requestTrx.transaction.calledOnce)
    assert.isTrue(outer.transaction.calledOnce)
  })

  test('ignores a request transaction that is already completed', async ({ assert }) => {
    const completed = createTransaction()
    completed.isCompleted = true
    const pool = stubPool(createTransaction())
    stubRequest({ tenantDb: completed })

    assert.isUndefined(currentRlsTransaction())
    await runInRlsTransaction(noContext, async () => {})

    assert.isTrue(pool.calledOnce)
    assert.isTrue(completed.transaction.notCalled)
  })

  test('detached work gets its own connection, also for nested calls', async ({ assert }) => {
    const inner = createTransaction()
    const own = createTransaction(inner)
    const requestTrx = createTransaction()
    const pool = stubPool(own)
    stubRequest({ tenantDb: requestTrx })

    const received = await runDetachedFromRequest(() =>
      runInRlsTransaction(noContext, () => runInRlsTransaction(noContext, async (trx) => trx))
    )

    assert.isTrue(pool.calledOnce)
    assert.isTrue(requestTrx.transaction.notCalled)
    assert.strictEqual(received, asClient(inner))
  })

  test('detached queries do not join the request transaction', async ({ assert }) => {
    stubRequest({ tenantDb: createTransaction() })

    assert.isUndefined(runDetachedFromRequest(() => currentRlsTransaction()))
  })

  test('work after the transaction starts at once when none is open', async ({ assert }) => {
    const completed = createTransaction()
    completed.isCompleted = true
    stubRequest({ authDb: completed })

    assert.equal(await runAfterTransaction(async () => 'done'), 'done')
  })

  test('work after the transaction waits for the outermost commit', async ({ assert }) => {
    const savepoint = createTransaction()
    const requestTrx = createTransaction(savepoint)
    stubRequest({ authDb: requestTrx })
    const work = sandbox.stub().callsFake(() => currentRlsTransaction())

    await runInRlsTransaction(noContext, async () => {
      runAfterTransaction(work)
    })

    assert.isTrue(work.notCalled)
    assert.isTrue(savepoint.after.notCalled)
    assert.isTrue(requestTrx.after.calledOnce)
    assert.equal(requestTrx.after.firstCall.args[0], 'commit')
    requestTrx.after.firstCall.args[1]()
    assert.isTrue(work.calledOnce)
    assert.isUndefined(work.firstCall.returnValue, 'the work must be detached')
  })

  test('work after a pooled transaction waits for its commit, also from a savepoint', async ({
    assert,
  }) => {
    const savepoint = createTransaction()
    const pooled = createTransaction(savepoint)
    stubPool(pooled)
    const work = sandbox.stub()

    await runInRlsTransaction(noContext, () =>
      runInRlsTransaction(noContext, async () => {
        runAfterTransaction(work, { evenOnRollback: true })
      })
    )

    assert.isTrue(work.notCalled)
    assert.isTrue(savepoint.after.notCalled)
    assert.deepEqual(
      pooled.after.getCalls().map((call) => call.args[0]),
      ['commit', 'rollback']
    )
  })

  test('work after a nested transaction of a plugin route waits for the request', async ({
    assert,
  }) => {
    const nested = createTransaction()
    const requestTrx = createTransaction(nested)
    stubRequest({ tenantDb: requestTrx })
    followNestedTransactions(asClient(requestTrx), 7)

    await asClient(requestTrx).transaction(async () => {
      runAfterTransaction(() => {})
    })

    assert.isTrue(nested.after.notCalled)
    assert.isTrue(requestTrx.after.calledOnce)
  })

  test('work after a savepoint of detached work waits for its transaction', async ({ assert }) => {
    const savepoint = createTransaction()
    const own = createTransaction(savepoint)

    await runDetachedFromRequest(() =>
      runInTenantSavepoint(asClient(own), 7, async () => {
        runAfterTransaction(() => {})
      })
    )

    assert.isTrue(savepoint.after.notCalled)
    assert.isTrue(own.after.calledOnce)
  })
})
