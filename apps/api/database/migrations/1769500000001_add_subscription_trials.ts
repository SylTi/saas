import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Optional free trials. prices.trial_days is the trial a checkout of the price starts with, null
 * for none. subscriptions.trial_ends_at records that a subscription started with a trial, so that
 * a tenant gets only one.
 */
export default class extends BaseSchema {
  async up(): Promise<void> {
    this.schema.alterTable('prices', (table) => {
      table.integer('trial_days').nullable()
    })
    this.schema.alterTable('subscriptions', (table) => {
      table.timestamp('trial_ends_at').nullable()
    })
  }

  async down(): Promise<void> {
    this.schema.alterTable('subscriptions', (table) => {
      table.dropColumn('trial_ends_at')
    })
    this.schema.alterTable('prices', (table) => {
      table.dropColumn('trial_days')
    })
  }
}
