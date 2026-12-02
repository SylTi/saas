import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Refunds of one-off plugin purchases.
 *
 * - plugin_purchases.provider_payment_reference: secondary provider ID that
 *   refund events carry instead of the purchase key (Stripe PaymentIntent).
 * - plugin_purchases.refunded_amount / refunded_at: cumulative refund state.
 * - plugin_purchases system lookup policy: refund webhooks do not carry the
 *   tenant, so the purchase is found under the system identity
 *   (user_id = 0 AND tenant_id = 0, read-only) before switching to its tenant.
 * - plugin_purchase_refunds: tenant-scoped ledger, one row per provider
 *   refund. The unique (provider, provider_refund_id) key makes refund
 *   webhooks idempotent across retried and sibling events.
 */
export default class extends BaseSchema {
  protected purchasesTable = 'plugin_purchases'
  protected refundsTable = 'plugin_purchase_refunds'
  protected systemLookupPolicy = 'plugin_purchases_system_lookup'

  async up(): Promise<void> {
    this.schema.alterTable(this.purchasesTable, (table) => {
      table.string('provider_payment_reference', 255).nullable()
      table.integer('refunded_amount').notNullable().defaultTo(0)
      table.timestamp('refunded_at', { useTz: true }).nullable()

      table.index(
        ['provider', 'provider_payment_reference'],
        'idx_plugin_purchases_payment_reference'
      )
    })

    this.schema.createTable(this.refundsTable, (table) => {
      table.increments('id').primary()
      table
        .integer('tenant_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('tenants')
        .onDelete('CASCADE')
      table
        .integer('plugin_purchase_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable(this.purchasesTable)
        .onDelete('CASCADE')
      table.string('provider', 20).notNullable()
      table.string('provider_refund_id', 255).notNullable()
      table.integer('amount').notNullable()
      table.timestamp('refunded_at', { useTz: true }).notNullable().defaultTo(this.now())

      table.unique(['provider', 'provider_refund_id'], 'idx_plugin_purchase_refunds_refund')
      table.index(['tenant_id', 'plugin_purchase_id'], 'idx_plugin_purchase_refunds_purchase')
    })

    this.defer(async (db) => {
      await db.rawQuery(`
        CREATE POLICY ${this.systemLookupPolicy} ON ${this.purchasesTable}
          FOR SELECT
          USING (app_current_user_id() = 0 AND app_current_tenant_id() = 0);
      `)
      await db.rawQuery(`SELECT app.apply_tenant_rls('${this.refundsTable}'::regclass);`)
      await db.rawQuery(`SELECT app.assert_tenant_scoped_table('${this.refundsTable}'::regclass);`)
    })
  }

  async down(): Promise<void> {
    for (const action of ['select', 'insert', 'update', 'delete']) {
      await this.db.rawQuery(
        `DROP POLICY IF EXISTS ${this.refundsTable}_tenant_${action} ON ${this.refundsTable};`
      )
    }
    await this.db.rawQuery(
      `DROP POLICY IF EXISTS ${this.systemLookupPolicy} ON ${this.purchasesTable};`
    )

    this.schema.dropTable(this.refundsTable)
    this.schema.alterTable(this.purchasesTable, (table) => {
      table.dropIndex(
        ['provider', 'provider_payment_reference'],
        'idx_plugin_purchases_payment_reference'
      )
      table.dropColumn('provider_payment_reference')
      table.dropColumn('refunded_amount')
      table.dropColumn('refunded_at')
    })
  }
}
