import { test } from '@japa/runner'
import {
  EncryptedColumnRegistry,
  encryptedColumnRegistry,
  type EncryptedColumn,
} from '#services/encrypted_columns'

const CORE_COLUMNS = [
  'users.mfa_secret',
  'oauth_accounts.access_token',
  'oauth_accounts.refresh_token',
]

const names = (columns: EncryptedColumn[]): string[] =>
  columns.map(({ table, column }) => `${table}.${column}`)

test.group('EncryptedColumnRegistry', () => {
  test('lists the core columns, without AAD, when no module is installed', async ({ assert }) => {
    const columns = await new EncryptedColumnRegistry(async () => null).all()

    assert.deepEqual(names(columns), CORE_COLUMNS)
    assert.isTrue(columns.every((column) => column.aadTemplate({ id: 1 }) === undefined))
  })

  test('adds the columns of an installed module after the core ones', async ({ assert }) => {
    const registered: EncryptedColumn = {
      table: 'extension_table',
      column: 'secret',
      idColumn: 'id',
      tenantIdColumn: 'tenant_id',
      aadTemplate: (row) => `tenant:${row.tenant_id}`,
    }

    const columns = await new EncryptedColumnRegistry(async () => [registered]).all()

    assert.deepEqual(names(columns), [...CORE_COLUMNS, 'extension_table.secret'])
    assert.strictEqual(columns[3], registered)
  })

  test('fails when an installed module cannot be loaded', async ({ assert }) => {
    const registry = new EncryptedColumnRegistry(() => Promise.reject(new Error('broken module')))

    await assert.rejects(() => registry.all(), 'broken module')
  })

  test('the application registry includes the core columns', async ({ assert }) => {
    assert.includeMembers(names(await encryptedColumnRegistry.all()), CORE_COLUMNS)
  })
})
