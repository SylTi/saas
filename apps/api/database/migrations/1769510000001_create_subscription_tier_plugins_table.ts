import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Plugins included in a subscription tier, and through it in every tier of a higher level. The
 * tier of a tenant then decides whether such a plugin is enabled, instead of its plugin_states
 * row: see plugin_enablement.ts.
 *
 * Global table, like subscription_tiers. The policy only keeps out the roles a Supabase project
 * exposes through its Data API, like the one of rate_limits.
 */
export default class extends BaseSchema {
  protected tableName = 'subscription_tier_plugins'

  async up(): Promise<void> {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id')
      table
        .integer('tier_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('subscription_tiers')
        .onDelete('CASCADE')
      // Same length as plugin_states.plugin_id
      table.string('plugin_id', 100).notNullable()
      table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(this.now())

      table.unique(['tier_id', 'plugin_id'])
      // Every plugin check looks up the tiers of a plugin
      table.index(['plugin_id'])
    })

    this.defer(async (db) => {
      await db.rawQuery(`ALTER TABLE ${this.tableName} ENABLE ROW LEVEL SECURITY`)
      await db.rawQuery(`
        CREATE POLICY ${this.tableName}_server_only ON ${this.tableName}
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
