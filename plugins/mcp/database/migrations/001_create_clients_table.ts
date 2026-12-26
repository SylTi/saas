import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * MCP Plugin - OAuth clients registered dynamically (RFC 7591)
 *
 * A platform table: the clients belong to the app, not to a workspace. Clients that publish a
 * metadata document are not stored.
 */
export default class extends BaseSchema {
  protected tableName = 'plugin_mcp_clients'

  async up(): Promise<void> {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').primary()
      table.string('client_id', 64).notNullable().unique()
      table.string('client_name', 200).notNullable()
      table.string('client_uri', 2000).nullable()
      table.jsonb('redirect_uris').notNullable()
      // Limits the registrations per address
      table.string('registration_ip', 64).nullable()
      table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(this.now())
      // Last authorization request: idle clients are deleted
      table.timestamp('last_used_at', { useTz: true }).nullable()
    })

    this.defer(async (db) => {
      await db.rawQuery(
        `CREATE INDEX idx_plugin_mcp_clients_registration ON ${this.tableName} (registration_ip, created_at)`
      )
      await db.rawQuery(`SELECT app.apply_platform_rls('${this.tableName}'::regclass, 'mcp');`)
      await db.rawQuery(`SELECT app.assert_platform_table('${this.tableName}'::regclass, 'mcp');`)
    })
  }

  async down(): Promise<void> {
    this.schema.dropTable(this.tableName)
  }
}
