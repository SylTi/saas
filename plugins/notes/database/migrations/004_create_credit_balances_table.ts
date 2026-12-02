import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Notes Plugin - Create Credit Balances Table
 *
 * Demo one-off purchase target: one credit balance per tenant, credited when
 * the "notes-credits-100" pack is paid and debited when it is refunded.
 */
export default class extends BaseSchema {
  protected tableName = 'plugin_notes_credit_balances'

  async up(): Promise<void> {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').primary()

      // Tenant isolation (required for RLS)
      table
        .integer('tenant_id')
        .unsigned()
        .notNullable()
        .unique()
        .references('id')
        .inTable('tenants')
        .onDelete('CASCADE')

      table.integer('balance').notNullable().defaultTo(0)
      table.timestamp('updated_at', { useTz: true }).defaultTo(this.now())
    })

    this.defer(async (db) => {
      await db.rawQuery(`SELECT app.apply_tenant_rls('${this.tableName}'::regclass);`)
      await db.rawQuery(`SELECT app.assert_tenant_scoped_table('${this.tableName}'::regclass);`)
    })
  }

  async down(): Promise<void> {
    for (const action of ['select', 'insert', 'update', 'delete']) {
      await this.db.rawQuery(
        `DROP POLICY IF EXISTS ${this.tableName}_tenant_${action} ON ${this.tableName};`
      )
    }

    this.schema.dropTable(this.tableName)
  }
}
