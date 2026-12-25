import type { ApplicationService, LoggerService } from '@adonisjs/core/types'
import { hookRegistry } from '@saas/plugins-core'
import { isPluginSchemaMismatchError } from '#exceptions/plugin_errors'

/**
 * Plugin Boot Provider
 *
 * This provider runs boot-time initialization of the plugin system.
 * It loads plugin manifests, validates capabilities, and mounts routes.
 *
 * CRITICAL: Plugin failures are isolated - one plugin failing does not crash the app.
 * The boot service quarantines failing plugins itself, so an error that escapes it
 * (schema mismatch, missing main-app, navigation collision...) is FATAL and prevents
 * the app from starting. In test mode it is only logged.
 *
 * Environment Variables:
 * - PLUGINS_BOOT_IN_TESTS: Set to 'true' to run plugin boot in test environment
 *   (By default, plugin boot is skipped in tests for speed)
 */
export default class PluginBootProvider {
  constructor(protected app: ApplicationService) {}

  /**
   * Boot lifecycle hook - runs after all providers are registered.
   *
   * This is where we perform plugin initialization because:
   * 1. The database connection is available
   * 2. All models and services are registered
   * 3. We can safely exit on a FATAL boot error
   */
  async boot(): Promise<void> {
    // Skip in test environment unless explicitly enabled
    const nodeEnv = process.env.NODE_ENV ?? 'development'
    const bootInTests = process.env.PLUGINS_BOOT_IN_TESTS === 'true'

    // Get logger from container
    let logger: LoggerService | null = null
    try {
      logger = await this.app.container.make('logger')
    } catch {
      // Logger not available
    }

    if (nodeEnv === 'test' && !bootInTests) {
      // Skip silently in test mode
      return
    }

    try {
      logger?.info('Starting plugin system boot...')

      // Dynamic import to avoid circular dependencies
      const { pluginBootService } = await import('#services/plugins/plugin_boot_service')

      // Boot plugins
      const result = await pluginBootService.boot()

      if (result.quarantined.length > 0) {
        for (const { pluginId, error } of result.quarantined) {
          logger?.warn({ pluginId, error }, 'Plugin quarantined during boot')
        }
      }

      logger?.info(
        {
          active: result.active.length,
          quarantined: result.quarantined.length,
          warnings: result.warnings,
        },
        'Plugin system boot completed'
      )

      // Emit lifecycle hook (awaited — plugins may need to initialize)
      await hookRegistry.doAction('app:boot', {
        active: result.active,
        quarantined: result.quarantined,
      })
    } catch (error) {
      await this.handleFatalBootError(error, nodeEnv, logger)
    }
  }

  /**
   * Stop startup on a fatal boot error. No plugin is active at this point, so
   * continuing would serve an application without any plugin route.
   */
  private async handleFatalBootError(
    error: unknown,
    nodeEnv: string,
    logger: LoggerService | null
  ): Promise<void> {
    const message = error instanceof Error ? error.message : String(error)
    const label = isPluginSchemaMismatchError(error)
      ? 'PLUGIN SCHEMA MISMATCH'
      : 'PLUGIN BOOT ERROR'

    console.error(`[${label}]`, message)

    if (nodeEnv === 'test') {
      logger?.warn({ error: message }, 'Plugin system boot error in test mode (non-fatal)')
      return
    }

    logger?.fatal({ err: error }, 'Plugin system boot failed. Server cannot start.')

    // Give logs time to flush before exiting
    await new Promise((resolve) => setTimeout(resolve, 100))

    process.exit(1)
  }

  /**
   * Ready lifecycle hook - called when the application is ready to accept requests.
   */
  async ready(): Promise<void> {
    await hookRegistry.doAction('app:ready', {})
  }

  /**
   * Shutdown lifecycle hook - called when the application is shutting down.
   */
  async shutdown(): Promise<void> {
    await hookRegistry.doAction('app:shutdown', {})
  }
}
