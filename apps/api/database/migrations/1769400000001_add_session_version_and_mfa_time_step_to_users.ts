import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * - session_version: part of every session identifier. Incrementing it makes all
 *   sessions issued before the change invalid.
 * - mfa_last_time_step: TOTP time step of the last accepted code, so that a code
 *   cannot be used twice.
 */
export default class extends BaseSchema {
  protected tableName = 'users'

  async up(): Promise<void> {
    this.schema.alterTable(this.tableName, (table) => {
      table.integer('session_version').notNullable().defaultTo(0)
      table.integer('mfa_last_time_step').nullable()
    })
  }

  async down(): Promise<void> {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('session_version')
      table.dropColumn('mfa_last_time_step')
    })
  }
}
