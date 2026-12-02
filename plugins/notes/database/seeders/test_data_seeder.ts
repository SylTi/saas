import db from '@adonisjs/lucid/services/db'
import { NOTES_CREDIT_PACKS } from '../../src/credits.js'

/**
 * Notes Plugin - Test data
 *
 * Credits the balance of every tenant with a recorded (unrefunded) notes
 * credit pack purchase, as the purchase webhook handler would have done.
 * Sets the balance outright so the seeder can run again safely.
 */
export async function seedTestData(): Promise<void> {
  const result = await db.rawQuery<{
    rows: Array<{ tenant_id: number; sku: string; count: string }>
  }>(
    `SELECT tenant_id, sku, COUNT(*) AS count
     FROM plugin_purchases
     WHERE plugin_id = 'notes' AND refunded_amount = 0
     GROUP BY tenant_id, sku`
  )

  const balances = new Map<number, number>()
  for (const row of result.rows) {
    const credits = (NOTES_CREDIT_PACKS[row.sku] ?? 0) * Number(row.count)
    balances.set(row.tenant_id, (balances.get(row.tenant_id) ?? 0) + credits)
  }

  for (const [tenantId, balance] of balances) {
    await db.rawQuery(
      `INSERT INTO plugin_notes_credit_balances (tenant_id, balance, updated_at)
       VALUES (?, ?, NOW())
       ON CONFLICT (tenant_id) DO UPDATE SET balance = EXCLUDED.balance, updated_at = NOW()`,
      [tenantId, balance]
    )
  }

  console.log(`  [notes] Seeded credit balances for ${balances.size} tenant(s)`)
}
