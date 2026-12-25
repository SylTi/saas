import { test } from '@japa/runner'
import { truncateAllTables } from '../bootstrap.js'
import { adminDb } from './helpers/plugin_purchase_fixtures.js'

// Declared in plugins/notes/plugin.meta.json `tables`, not in the bootstrap's own list
const TABLE = 'plugin_notes_credit_balances'

test.group('truncateAllTables', () => {
  test('empties a table declared in a plugin manifest', async ({ assert }) => {
    const admin = adminDb()
    // Without its foreign keys, truncating `tenants` no longer cascades to the table
    const { rows: foreignKeys } = await admin.rawQuery(
      `SELECT conname, pg_get_constraintdef(oid) AS definition
         FROM pg_constraint WHERE conrelid = ?::regclass AND contype = 'f'`,
      [TABLE]
    )
    for (const { conname } of foreignKeys) {
      await admin.rawQuery(`ALTER TABLE "${TABLE}" DROP CONSTRAINT "${conname}"`)
    }

    try {
      await admin.table(TABLE).insert({ tenant_id: 2_000_000_000, balance: 1 })

      await truncateAllTables()

      const [{ count }] = await admin.from(TABLE).count('* as count')
      assert.equal(Number(count), 0)
    } finally {
      await admin.from(TABLE).where('tenant_id', 2_000_000_000).delete()
      for (const { conname, definition } of foreignKeys) {
        await admin.rawQuery(`ALTER TABLE "${TABLE}" ADD CONSTRAINT "${conname}" ${definition}`)
      }
    }
  })
})
