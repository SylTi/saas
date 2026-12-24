import { BaseCommand, args } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import { pluginRegistry } from '@saas/plugins-core'
import { pluginBootService } from '#services/plugins/plugin_boot_service'
import { pluginJobRegistry, type PluginJob } from '#services/plugins/plugin_job_registry'
import { runPluginJobs, type PluginJobResult } from '#services/plugins/plugin_job_runner'
import { importOptional } from '#utils/optional_import'

/** Time to close the connections once the jobs are done */
const EXIT_GRACE_MS = 5000

/** Optional module that adds its own work before and after the jobs */
interface JobRunExtension {
  aroundJobRun<T>(run: () => Promise<T>): Promise<T>
}

/**
 * Plugins Run Jobs Command
 *
 * Runs the background jobs of the plugins once. Start it from an external scheduler.
 *
 * Usage:
 *   node ace plugins:run-jobs                                      # Every job
 *   node ace plugins:run-jobs support                              # Every job of a plugin
 *   node ace plugins:run-jobs support support:auto-close-resolved  # One job
 */
export default class PluginsRunJobs extends BaseCommand {
  static commandName = 'plugins:run-jobs'
  static description = 'Run the background jobs registered by plugins'

  static options: CommandOptions = {
    startApp: true,
  }

  @args.string({ description: 'Only run the jobs of this plugin', required: false })
  declare pluginId?: string

  @args.string({ description: 'Only run this job of the plugin', required: false })
  declare jobName?: string

  async run(): Promise<void> {
    try {
      await this.loadPlugins()
      await this.runJobs()
    } finally {
      this.ensureExit()
    }
  }

  private async runJobs(): Promise<void> {
    const jobs = pluginJobRegistry.list({ pluginId: this.pluginId, name: this.jobName })
    if (jobs.length === 0) {
      this.reportNoJob()
      return
    }

    for (const { pluginId, name, status } of await this.runWithExtension(jobs)) {
      const line = `${pluginId} ${name}: ${status}`
      // A scheduler that names a plugin expects it to run
      if (status === 'failed' || (status === 'inactive' && this.pluginId)) {
        this.logger.error(line)
        this.exitCode = 1
      } else {
        this.logger.info(line)
      }
    }
  }

  private async runWithExtension(jobs: PluginJob[]): Promise<PluginJobResult[]> {
    const extension = await this.loadExtension()
    const run = (): Promise<PluginJobResult[]> => runPluginJobs(jobs)
    return extension ? extension.aroundJobRun(run) : run()
  }

  private async loadExtension(): Promise<JobRunExtension | null> {
    return importOptional(
      // @ts-ignore - Optional module: not installed by default
      () => import('#services/plugins/plugin_jobs_enterprise'),
      'services/plugins/plugin_jobs_enterprise'
    )
  }

  /**
   * A timer or connection left by a plugin, or a handler that passed its time limit, would
   * keep the process alive. This timer does not, so it only fires in that case.
   */
  private ensureExit(): void {
    if (this.kernel.getMainCommand() === this) {
      setTimeout(() => process.exit(), EXIT_GRACE_MS).unref()
    }
  }

  /** The plugin system only starts by itself in the API process. */
  private async loadPlugins(): Promise<void> {
    if (pluginBootService.getStatus().booted) {
      return
    }
    await pluginBootService.boot()
    // Plugins register their jobs together with their routes
    await pluginBootService.mountRoutes()
  }

  private reportNoJob(): void {
    if (!this.pluginId) {
      this.logger.info('No plugin registered a job')
      return
    }
    this.exitCode = 1
    const plugin = pluginRegistry.get(this.pluginId)
    if (plugin?.status === 'quarantined') {
      this.logger.error(`Plugin ${this.pluginId} is quarantined: ${plugin.errorMessage}`)
      return
    }
    this.logger.error(`No such job: ${[this.pluginId, this.jobName].filter(Boolean).join(' ')}`)
  }
}
