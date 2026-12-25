import { test } from '@japa/runner'
import { EncryptionService } from '#services/encryption_service'
import {
  EncryptedColumnRegistry,
  encryptedColumnRegistry,
  type EncryptedColumn,
} from '#services/encrypted_columns'

const CORE_COLUMNS = [
  'users.mfa_secret',
  'oauth_accounts.access_token',
  'oauth_accounts.refresh_token',
  'plugin_states.config',
]

const names = (columns: EncryptedColumn[]): string[] =>
  columns.map(({ table, column }) => `${table}.${column}`)

test.group('EncryptedColumnRegistry', () => {
  test('lists the core columns when no module is installed', async ({ assert }) => {
    const columns = await new EncryptedColumnRegistry(async () => null).all()

    assert.deepEqual(names(columns), CORE_COLUMNS)
    assert.isTrue(
      columns.slice(0, 3).every((column) => column.aadTemplate({ id: 1 }) === undefined)
    )
  })

  test('reads what the chatbot plugin encrypted and moves it to a new key', async ({ assert }) => {
    // Written by encryptApiKey() of the chatbot plugin with a throwaway key. Its own spec has
    // the same values: a change of the format on either side must fail there or here
    const pluginKey = 'throwaway-vector-master-key-for-tests-only'
    const encrypted =
      'enc:v1:k1:eAMfRlL0fDaJjIVYr20OEQ==:zThH418Z4UP8c66D:FTfxl3cKKnz72R5FDwomFw==:GhezfEQOCwIl11GxQvMGFz5mDiAQpZkj'
    const columns = await new EncryptedColumnRegistry(async () => null).all()
    const column = columns.find(({ table }) => table === 'plugin_states')!
    const aad = column.aadTemplate({ id: 1, tenant_id: 7 })
    const newKey = { id: 'new', key: 'another-throwaway-master-key-for-tests-only' }
    const rotating = new EncryptionService(undefined, [newKey, { id: 'old', key: pluginKey }])

    assert.equal(aad, 'table:plugin_chatbot_provider_configs|field:api_key')
    assert.deepEqual(column.jsonPath, ['providerConfig', 'api_key_encrypted'])
    assert.deepEqual(column.rowFilter, { plugin_id: 'chatbot' })
    assert.equal(rotating.decrypt(encrypted, aad), 'sk-vector-not-a-real-key')

    const rotated = rotating.reencrypt(encrypted, aad, aad)
    const afterwards = new EncryptionService(undefined, [newKey])
    assert.isTrue(afterwards.isEncryptedWithPrimaryKey(rotated))
    assert.equal(afterwards.decrypt(rotated, aad), 'sk-vector-not-a-real-key')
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
    assert.strictEqual(columns[4], registered)
  })

  test('fails when an installed module cannot be loaded', async ({ assert }) => {
    const registry = new EncryptedColumnRegistry(() => Promise.reject(new Error('broken module')))

    await assert.rejects(() => registry.all(), 'broken module')
  })

  test('the application registry includes the core columns', async ({ assert }) => {
    assert.includeMembers(names(await encryptedColumnRegistry.all()), CORE_COLUMNS)
  })
})
