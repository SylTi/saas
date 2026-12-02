import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * One-off plugin purchases (e.g. credit packs).
 *
 * - plugin_purchasable_prices: admin-managed, global (like `prices`). Maps a
 *   plugin SKU declared in plugin.meta.json to a payment provider price.
 * - plugin_purchases: tenant-scoped ledger of completed purchases. The unique
 *   (provider, provider_payment_id) key makes webhook fulfilment idempotent.
 */
export default class extends BaseSchema {
  protected pricesTable = 'plugin_purchasable_prices'
  protected purchasesTable = 'plugin_purchases'

  async up(): Promise<void> {
    this.schema.createTable(this.pricesTable, (table) => {
      table.increments('id').primary()
      table.string('plugin_id', 100).notNullable()
      table.string('sku', 64).notNullable()
      table.string('provider', 20).notNullable()
      // Stripe/Paddle price ID, LemonSqueezy variant ID, Polar product ID
      table.string('provider_price_id', 255).notNullable()
      table.string('currency', 3).notNullable()
      table.integer('unit_amount').notNullable()
      table.boolean('is_active').notNullable().defaultTo(true)
      table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('updated_at', { useTz: true }).nullable()

      table.unique(['plugin_id', 'sku', 'provider'], 'idx_plugin_purchasable_prices_sku')
      table.unique(['provider', 'provider_price_id'], 'idx_plugin_purchasable_prices_provider')
    })

    this.schema.createTable(this.purchasesTable, (table) => {
      table.increments('id').primary()
      table
        .integer('tenant_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('tenants')
        .onDelete('CASCADE')
      table.string('plugin_id', 100).notNullable()
      table.string('sku', 64).notNullable()
      table
        .integer('purchasable_price_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable(this.pricesTable)
        .onDelete('SET NULL')
      table.string('provider', 20).notNullable()
      table.string('provider_payment_id', 255).notNullable()
      table.integer('amount').nullable()
      table.string('currency', 3).nullable()
      table
        .integer('purchased_by_user_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('users')
        .onDelete('SET NULL')
      table.timestamp('completed_at', { useTz: true }).notNullable().defaultTo(this.now())

      table.unique(['provider', 'provider_payment_id'], 'idx_plugin_purchases_payment')
      table.index(['tenant_id', 'plugin_id'], 'idx_plugin_purchases_tenant_plugin')
    })

    this.defer(async (db) => {
      await db.rawQuery(`SELECT app.apply_tenant_rls('${this.purchasesTable}'::regclass);`)
      await db.rawQuery(
        `SELECT app.assert_tenant_scoped_table('${this.purchasesTable}'::regclass);`
      )
    })
  }

  async down(): Promise<void> {
    for (const action of ['select', 'insert', 'update', 'delete']) {
      await this.db.rawQuery(
        `DROP POLICY IF EXISTS ${this.purchasesTable}_tenant_${action} ON ${this.purchasesTable};`
      )
    }

    this.schema.dropTable(this.purchasesTable)
    this.schema.dropTable(this.pricesTable)
  }
}
