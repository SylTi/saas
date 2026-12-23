import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Providers deliver webhooks out of order. Recording which subscription an event is about and
 * when it occurred lets a late event be recognised and ignored.
 */
export default class extends BaseSchema {
  protected tableName = 'processed_webhook_events'

  async up(): Promise<void> {
    this.schema.alterTable(this.tableName, (table) => {
      table.string('subject_id', 255).nullable()
      table.timestamp('occurred_at', { useTz: true }).nullable()
      table.index(['provider', 'subject_id'], 'idx_processed_webhook_events_subject')
    })
  }

  async down(): Promise<void> {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropIndex(['provider', 'subject_id'], 'idx_processed_webhook_events_subject')
      table.dropColumn('subject_id')
      table.dropColumn('occurred_at')
    })
  }
}
