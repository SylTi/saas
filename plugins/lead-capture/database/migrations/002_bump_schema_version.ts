import { BaseSchema } from '@adonisjs/lucid/schema'
import { setPluginSchemaVersion } from '@saas/plugins-core/migrations'

/**
 * Lead Capture Plugin - Bump Schema Version to 1
 */
export default class extends BaseSchema {
  async up(): Promise<void> {
    await setPluginSchemaVersion('lead-capture', 1, this.db)
  }

  async down(): Promise<void> {
    await setPluginSchemaVersion('lead-capture', 0, this.db)
  }
}
