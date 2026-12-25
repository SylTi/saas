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
  const tenantCount = await db.transaction(async (trx) => {
    // Transaction-local RLS context, as the seeder may run as a role subject to RLS.
    // user_id=0 and tenant_id=0 are the system identity, which can read every purchase.
    await trx.rawQuery(
      "SELECT set_config('app.user_id', '0', true), set_config('app.tenant_id', '0', true)"
    )
    const result = await trx.rawQuery<{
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
      // A balance can only be written in the context of its tenant
      await trx.rawQuery("SELECT set_config('app.tenant_id', ?, true)", [String(tenantId)])
      await trx.rawQuery(
        `INSERT INTO plugin_notes_credit_balances (tenant_id, balance, updated_at)
         VALUES (?, ?, NOW())
         ON CONFLICT (tenant_id) DO UPDATE SET balance = EXCLUDED.balance, updated_at = NOW()`,
        [tenantId, balance]
      )
    }

    return balances.size
  })

  console.log(`  [notes] Seeded credit balances for ${tenantCount} tenant(s)`)
}
