import { test } from '@japa/runner'
import sinon from 'sinon'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { ensureTenantRlsContext } from '#utils/rls_context'

const TENANT_ID = 7

/** Transaction bound to `boundTenant`, whose writes to the settings are recorded */
function createTransaction(boundTenant: string | null): {
  trx: TransactionClientContract
  writes: () => unknown[]
} {
  const rawQuery = sinon.stub().resolves({ rows: [{ tenant_id: boundTenant }] })
  return {
    trx: { rawQuery } as unknown as TransactionClientContract,
    writes: () =>
      rawQuery
        .getCalls()
        .map(({ args }) => args)
        .filter(([sql]) => sql.includes('set_config')),
  }
}

test.group('ensureTenantRlsContext', () => {
  test('keeps the context of a transaction bound to the tenant')
    .with([undefined, 3])
    .run(async ({ assert }, userId) => {
      const { trx, writes } = createTransaction(String(TENANT_ID))

      await ensureTenantRlsContext(trx, TENANT_ID, userId)

      assert.deepEqual(writes(), [])
    })

  test('binds the transaction to the tenant without the system identity (was: {$self})')
    .with([null, '', '0', '8'])
    .run(async ({ assert }, boundTenant) => {
      const { trx, writes } = createTransaction(boundTenant)

      await ensureTenantRlsContext(trx, TENANT_ID)

      assert.deepEqual(writes(), [
        [
          "SELECT set_config('app.tenant_id', ?, true), set_config('app.user_id', '', true)",
          [String(TENANT_ID)],
        ],
      ])
    })

  test('acts for the given user when it binds the transaction', async ({ assert }) => {
    const { trx, writes } = createTransaction(null)

    await ensureTenantRlsContext(trx, TENANT_ID, 3)

    assert.deepEqual(writes(), [
      ["SELECT set_config('app.tenant_id', ?, true)", [String(TENANT_ID)]],
      ["SELECT set_config('app.user_id', ?, true)", ['3']],
    ])
  })
})
