import type { BaseCommand } from '@adonisjs/core/ace'
import type { ApplicationService } from '@adonisjs/core/types'
import type { RawQueryBindings } from '@adonisjs/lucid/types/querybuilder'
import { reconcilePluginMigrationHistory } from '@saas/config/plugins/migrations'

/**
 * Points the recorded plugin migrations at this checkout before a migration command runs.
 *
 * Lucid records them under their absolute path. Without this, a database migrated from
 * another directory (new release folder, container) would run every plugin migration again.
 *
 * Registered for the console environment only.
 */
export default class PluginMigrationHistoryProvider {
  constructor(protected app: ApplicationService) {}

  async start(): Promise<void> {
    const ace = await this.app.container.make('ace')
    ace.executing((command: BaseCommand) => this.reconcile(command))
  }

  private async reconcile(command: BaseCommand & { connection?: string }): Promise<void> {
    if (!command.commandName.startsWith('migration:')) {
      return
    }

    const db = await this.app.container.make('lucid.db')
    const connection = command.connection ?? db.primaryConnectionName
    if (!db.manager.has(connection)) {
      return // The command reports the unknown connection itself
    }

    const client = db.connection(connection)
    const relocated = await reconcilePluginMigrationHistory({
      rawQuery: (sql, bindings) => client.rawQuery(sql, bindings as RawQueryBindings),
    })
    if (relocated > 0) {
      command.logger.info(`Relocated ${relocated} plugin migration record(s) to this directory`)
    }
  }
}
