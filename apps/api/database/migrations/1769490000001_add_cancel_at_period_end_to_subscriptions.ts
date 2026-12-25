import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * A subscription cancelled at the payment provider stays active until the end of the paid period.
 * This tells it apart from one that will renew. Existing rows are corrected by the next webhook of
 * their subscription.
 */
export default class extends BaseSchema {
  protected tableName = 'subscriptions'

  async up(): Promise<void> {
    this.schema.alterTable(this.tableName, (table) => {
      table.boolean('cancel_at_period_end').notNullable().defaultTo(false)
    })
  }

  async down(): Promise<void> {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('cancel_at_period_end')
    })
  }
}
