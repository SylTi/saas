import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Rate limit counters, used when LIMITER_STORE=database.
 *
 * Global table, written by the API before a user or tenant context exists, so the
 * policy is not tenant-scoped. It only keeps out the roles a Supabase project
 * exposes through its Data API, which could otherwise read or reset the counters.
 */
export default class extends BaseSchema {
  protected tableName = 'rate_limits'

  async up(): Promise<void> {
    this.schema.createTable(this.tableName, (table) => {
      table.string('key', 255).notNullable().primary()
      table.integer('points').notNullable().defaultTo(0)
      table.bigInteger('expire').nullable()
    })

    this.defer(async (db) => {
      await db.rawQuery(`ALTER TABLE ${this.tableName} ENABLE ROW LEVEL SECURITY`)
      await db.rawQuery(`
        CREATE POLICY rate_limits_server_only ON ${this.tableName}
          FOR ALL
          USING (current_user NOT IN ('anon', 'authenticated'))
          WITH CHECK (current_user NOT IN ('anon', 'authenticated'))
      `)
    })
  }

  async down(): Promise<void> {
    this.schema.dropTable(this.tableName)
  }
}
