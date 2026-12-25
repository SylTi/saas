import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Paddle and Polar keep one customer per email address, so all workspaces of one owner share the
 * same provider customer. The unique constraint made the webhook of the second workspace fail
 * after its payment. (tenant_id, provider) stays unique.
 */
export default class extends BaseSchema {
  protected tableName = 'payment_customers'

  async up(): Promise<void> {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropUnique(['provider_customer_id'])
      table.index(['provider', 'provider_customer_id'], 'payment_customers_provider_customer_index')
    })
  }

  /** Fails when workspaces already share a customer: their billing links must not be deleted */
  async down(): Promise<void> {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropIndex([], 'payment_customers_provider_customer_index')
      table.unique(['provider_customer_id'])
    })
  }
}
