import type { ApplicationService } from '@adonisjs/core/types'
import { RlsBypassError, checkDatabaseRole, getDatabaseRole } from '#services/database_role_service'
import { isEnabled } from '#utils/database_options'

/**
 * Checks at startup that PostgreSQL enforces RLS for the role the API connects as.
 *
 * Otherwise a query that misses its tenant filter returns the rows of every tenant, and
 * nothing else reveals it. This is a warning, unless the operator turned enforcement on
 * with DB_ENFORCE_RLS: the API then refuses to start.
 *
 * Registered for the web environment only: commands and migrations may use the owner role.
 */
export default class DatabaseRoleProvider {
  constructor(protected app: ApplicationService) {}

  async boot(): Promise<void> {
    // Dynamic import: the env file is loaded while the application boots
    const { default: env } = await import('#start/env')
    const enforceRls = isEnabled(env.get('DB_ENFORCE_RLS'))

    const logger = await this.app.container.make('logger')
    const db = await this.app.container.make('lucid.db')

    try {
      const warning = checkDatabaseRole(await getDatabaseRole(db.connection()), { enforceRls })
      if (warning) {
        logger.warn(warning)
      }
    } catch (error) {
      if (!enforceRls) {
        logger.warn({ err: error }, 'Could not check the database role: is it reachable?')
        return
      }
      if (!(error instanceof RlsBypassError)) {
        throw error
      }

      console.error('[DATABASE ROLE]', error.message)
      logger.fatal({ err: error }, 'Server cannot start.')

      // Give logs time to flush before exiting
      await new Promise((resolve) => setTimeout(resolve, 100))

      process.exit(1)
    }
  }
}
