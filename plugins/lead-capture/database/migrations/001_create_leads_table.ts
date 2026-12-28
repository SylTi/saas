import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Lead Capture Plugin - Leads
 *
 * A platform table: the leads belong to whoever runs the app, not to a workspace. One row per
 * email and source.
 */
export default class extends BaseSchema {
  protected tableName = 'plugin_lead-capture_leads'

  async up(): Promise<void> {
    this.schema.createTable(this.tableName, (table) => {
      table.uuid('id').primary().defaultTo(this.raw('gen_random_uuid()'))
      // Trimmed and lower-cased
      table.string('email', 254).notNullable()
      table.string('source', 64).notNullable()
      // The notice shown next to the email field at the last submission, and when
      table.string('notice_id', 64).notNullable()
      table.timestamp('notice_shown_at', { useTz: true }).notNullable()
      // A small JSON object sent with the email, such as the answers of a calculator
      table.jsonb('payload').nullable()
      table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(this.now())
      // Last submission: the retention period counts from it
      table.timestamp('last_seen_at', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('unsubscribed_at', { useTz: true }).nullable()
      table.unique(['email', 'source'])
      table.index(['last_seen_at'])
    })

    this.defer(async (db) => {
      await db.rawQuery(
        `SELECT app.apply_platform_rls('"${this.tableName}"'::regclass, 'lead-capture');`
      )
      await db.rawQuery(
        `SELECT app.assert_platform_table('"${this.tableName}"'::regclass, 'lead-capture');`
      )
    })
  }

  async down(): Promise<void> {
    this.schema.dropTable(this.tableName)
  }
}
