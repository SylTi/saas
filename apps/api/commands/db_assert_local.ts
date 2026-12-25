import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import env from '#start/env'
import { findUnsafeTargetReason } from '#utils/local_database'

/**
 * Fails unless the configured database is local. Run it before a destructive command:
 * it reads the same environment, exported variables included.
 *
 * Usage:
 *   node ace db:assert-local
 *   node ace db:assert-local --database=saas_test
 */
export default class DbAssertLocal extends BaseCommand {
  static commandName = 'db:assert-local'
  static description = 'Fail unless the configured database runs on this machine'

  static options: CommandOptions = {
    startApp: true,
  }

  @flags.string({ description: 'Also require this exact database name' })
  declare database?: string

  async run(): Promise<void> {
    const reason = findUnsafeTargetReason(
      { host: env.get('DB_HOST'), database: env.get('DB_DATABASE') },
      this.database
    )

    if (reason) {
      this.logger.error(`Refusing to continue: ${reason}`)
      this.exitCode = 1
    }
  }
}
