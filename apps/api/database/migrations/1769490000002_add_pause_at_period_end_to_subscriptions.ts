import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * A subscription with a scheduled pause does not renew at the end of the period, but the payment
 * provider can bill it again later. So it is not cancelled, and can still be. Existing rows are
 * corrected by the next webhook of their subscription.
 */
export default class extends BaseSchema {
  protected tableName = 'subscriptions'

  async up(): Promise<void> {
    this.schema.alterTable(this.tableName, (table) => {
      table.boolean('pause_at_period_end').notNullable().defaultTo(false)
    })
  }

  async down(): Promise<void> {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('pause_at_period_end')
    })
  }
}
