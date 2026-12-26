import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * MCP Plugin - Grants, authorization codes and refresh tokens
 *
 * Tenant tables: a grant is the access a member gave an assistant in one workspace. Codes and
 * tokens are stored as SHA-256 hashes.
 */
export default class extends BaseSchema {
  async up(): Promise<void> {
    this.schema.createTable('plugin_mcp_grants', (table) => {
      table.increments('id').primary()
      table
        .integer('tenant_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('tenants')
        .onDelete('CASCADE')
      table
        .integer('user_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
      // A registered client_id, or the URL of a metadata document
      table.string('client_id', 2000).notNullable()
      table.string('client_name', 200).notNullable()
      table.string('redirect_uri', 2000).notNullable()
      table.string('resource', 2000).notNullable()
      table.specificType('scopes', 'text[]').notNullable()
      // The current access token (auth_tokens)
      table.uuid('access_token_id').nullable()
      table.string('access_token_hash', 64).nullable()
      table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('last_used_at', { useTz: true }).notNullable().defaultTo(this.now())
    })

    this.schema.createTable('plugin_mcp_codes', (table) => {
      table.increments('id').primary()
      table
        .integer('tenant_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('tenants')
        .onDelete('CASCADE')
      table
        .integer('user_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
      table.string('client_id', 2000).notNullable()
      table.string('client_name', 200).notNullable()
      table.string('redirect_uri', 2000).notNullable()
      table.string('resource', 2000).notNullable()
      table.specificType('scopes', 'text[]').notNullable()
      table.string('code_challenge', 128).notNullable()
      table.string('code_hash', 64).notNullable().unique()
      table.timestamp('expires_at', { useTz: true }).notNullable()
      table.timestamp('used_at', { useTz: true }).nullable()
      // The grant the code created: a second use of the code revokes it
      table
        .integer('grant_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('plugin_mcp_grants')
        .onDelete('CASCADE')
      table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(this.now())
    })

    this.schema.createTable('plugin_mcp_refresh_tokens', (table) => {
      table.increments('id').primary()
      table
        .integer('tenant_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('tenants')
        .onDelete('CASCADE')
      table
        .integer('grant_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('plugin_mcp_grants')
        .onDelete('CASCADE')
      table.string('token_hash', 64).notNullable().unique()
      table.timestamp('expires_at', { useTz: true }).notNullable()
      // Set when the token is rotated: using it again revokes the grant
      table.timestamp('used_at', { useTz: true }).nullable()
      table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(this.now())
    })

    this.defer(async (db) => {
      await db.rawQuery(
        'CREATE INDEX idx_plugin_mcp_grants_user ON plugin_mcp_grants (tenant_id, user_id)'
      )
      await db.rawQuery(
        'CREATE INDEX idx_plugin_mcp_grants_token ON plugin_mcp_grants (tenant_id, access_token_id)'
      )
      await db.rawQuery(
        'CREATE INDEX idx_plugin_mcp_grants_idle ON plugin_mcp_grants (tenant_id, last_used_at)'
      )
      await db.rawQuery(
        'CREATE INDEX idx_plugin_mcp_codes_grant ON plugin_mcp_codes (tenant_id, grant_id)'
      )
      await db.rawQuery(
        'CREATE INDEX idx_plugin_mcp_refresh_tokens_grant ON plugin_mcp_refresh_tokens (tenant_id, grant_id)'
      )
      for (const table of ['plugin_mcp_grants', 'plugin_mcp_codes', 'plugin_mcp_refresh_tokens']) {
        await db.rawQuery(`SELECT app.apply_tenant_rls('${table}'::regclass);`)
        await db.rawQuery(`SELECT app.assert_tenant_scoped_table('${table}'::regclass);`)
      }
    })
  }

  async down(): Promise<void> {
    this.schema.dropTable('plugin_mcp_refresh_tokens')
    this.schema.dropTable('plugin_mcp_codes')
    this.schema.dropTable('plugin_mcp_grants')
  }
}
