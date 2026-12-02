import { BaseSchema } from '@adonisjs/lucid/schema'
import { setPluginSchemaVersion } from '@saas/plugins-core/migrations'

/**
 * Notes Plugin - Bump Schema Version to 2 (credit balances).
 */
export default class extends BaseSchema {
  async up(): Promise<void> {
    await setPluginSchemaVersion('notes', 2, this.db)
  }

  async down(): Promise<void> {
    await setPluginSchemaVersion('notes', 1, this.db)
  }
}
