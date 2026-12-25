import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * One active subscription per tenant.
 *
 * Where a tenant has several, the newest one stays active (the one the application already used)
 * and the others become cancelled. This does not cancel them at the payment provider: rows with a
 * provider_subscription_id that are cancelled here may still be billed there.
 */
export default class extends BaseSchema {
  protected tableName = 'subscriptions'

  async up(): Promise<void> {
    this.defer(async (db) => {
      // No subscription may be activated between the clean-up and the index
      await db.rawQuery(`LOCK TABLE ${this.tableName} IN SHARE ROW EXCLUSIVE MODE`)
      // Row-level security is forced on this table: act as the system identity
      await db.rawQuery(`SELECT set_config('app.user_id', '0', true)`)
      await db.rawQuery(`
        UPDATE ${this.tableName} SET status = 'cancelled', updated_at = NOW()
        WHERE id IN (
          SELECT id FROM (
            SELECT id, ROW_NUMBER() OVER (
              PARTITION BY tenant_id ORDER BY created_at DESC, id DESC
            ) AS age_rank
            FROM ${this.tableName}
            WHERE status = 'active'
          ) ranked
          WHERE age_rank > 1
        )
      `)
      await db.rawQuery(`
        CREATE UNIQUE INDEX subscriptions_one_active_per_tenant
        ON ${this.tableName} (tenant_id) WHERE status = 'active'
      `)
    })
  }

  async down(): Promise<void> {
    this.defer(async (db) => {
      await db.rawQuery('DROP INDEX IF EXISTS subscriptions_one_active_per_tenant')
    })
  }
}
