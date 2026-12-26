import { BaseSchema } from '@adonisjs/lucid/schema'
import { setPluginSchemaVersion } from '@saas/plugins-core/migrations'

/**
 * MCP Plugin - Bump Schema Version to 1
 */
export default class extends BaseSchema {
  async up(): Promise<void> {
    await setPluginSchemaVersion('mcp', 1, this.db)
  }

  async down(): Promise<void> {
    await setPluginSchemaVersion('mcp', 0, this.db)
  }
}
