import { BaseSchema } from '@adonisjs/lucid/schema'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'

/**
 * Remove the request data that saving a plugin config stored by mistake.
 *
 * The route used to merge three keys of its own request into the saved config, over any value
 * the config had for them: "params", "headers" and "cookies". They hold session cookies.
 *
 * A config is only changed when it has all three as that request produced them: route params
 * that are exactly the id of the plugin of the row, headers with the "host" every request has,
 * and a cookie object. A plugin setting that happens to use one of these names is kept.
 */
const HAS_REQUEST_DATA = `
  config->'params' = jsonb_build_object('pluginId', plugin_id)
  AND jsonb_typeof(config->'headers'->'host') = 'string'
  AND jsonb_typeof(config->'cookies') = 'object'
`

export default class extends BaseSchema {
  async up(): Promise<void> {
    this.defer(async (db) => {
      // RLS is forced on this table: the system identity can list every row, but only the
      // tenant of a row can change it
      await this.useContext(db, 0)
      const { rows } = await db.rawQuery<{ rows: { tenant_id: number }[] }>(
        `SELECT DISTINCT tenant_id FROM plugin_states WHERE ${HAS_REQUEST_DATA}`
      )

      for (const { tenant_id: tenantId } of rows) {
        await this.useContext(db, tenantId)
        await db.rawQuery(
          `UPDATE plugin_states
           SET config = config - ARRAY['params', 'headers', 'cookies']
           WHERE tenant_id = ? AND ${HAS_REQUEST_DATA}`,
          [tenantId]
        )
      }
    })
  }

  /**
   * Nothing to restore: the removed values were never plugin settings.
   */
  async down(): Promise<void> {}

  private async useContext(db: QueryClientContract, tenantId: number): Promise<void> {
    await db.rawQuery(
      `SELECT set_config('app.user_id', '0', true), set_config('app.tenant_id', ?, true)`,
      [String(tenantId)]
    )
  }
}
