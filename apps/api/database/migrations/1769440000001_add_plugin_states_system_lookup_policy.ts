import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Plugin States System Lookup Policy
 *
 * plugin_states only had tenant policies, so host code that lists the tenants a
 * plugin is enabled for matched no row when the database role is subject to RLS.
 *
 * Adds a read-only policy for the system identity (user_id = 0 AND tenant_id = 0),
 * like plugin_purchases_system_lookup. Writes still require the tenant context.
 */
export default class extends BaseSchema {
  protected tableName = 'plugin_states'
  protected systemLookupPolicy = 'plugin_states_system_lookup'

  async up(): Promise<void> {
    await this.db.rawQuery(`
      CREATE POLICY ${this.systemLookupPolicy} ON ${this.tableName}
        FOR SELECT
        USING (app_current_user_id() = 0 AND app_current_tenant_id() = 0);
    `)
  }

  async down(): Promise<void> {
    await this.db.rawQuery(`DROP POLICY IF EXISTS ${this.systemLookupPolicy} ON ${this.tableName};`)
  }
}
