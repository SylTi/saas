import type { JobsRegistrar } from '@saas/plugins-core'

export type PluginJobHandler = Parameters<JobsRegistrar['register']>[1]

export type PluginJob = { pluginId: string; name: string; handler: PluginJobHandler }

/**
 * Background jobs registered by plugins. They only run when PluginJobRunner is called.
 */
export class PluginJobRegistry {
  private readonly jobs = new Map<string, Map<string, PluginJobHandler>>()

  register(pluginId: string, name: string, handler: PluginJobHandler): void {
    const pluginJobs = this.jobs.get(pluginId) ?? new Map<string, PluginJobHandler>()
    if (!name.trim()) {
      throw new Error(`Plugin "${pluginId}" registered a job without a name`)
    }
    if (pluginJobs.has(name)) {
      throw new Error(`Plugin "${pluginId}" registered the job "${name}" twice`)
    }
    this.jobs.set(pluginId, pluginJobs.set(name, handler))
  }

  list(filter: { pluginId?: string; name?: string } = {}): PluginJob[] {
    return [...this.jobs]
      .flatMap(([pluginId, jobs]) =>
        [...jobs].map(([name, handler]) => ({ pluginId, name, handler }))
      )
      .filter(
        (job) =>
          (filter.pluginId === undefined || job.pluginId === filter.pluginId) &&
          (filter.name === undefined || job.name === filter.name)
      )
  }

  unregister(pluginId: string): void {
    this.jobs.delete(pluginId)
  }

  clear(): void {
    this.jobs.clear()
  }
}

export const pluginJobRegistry = new PluginJobRegistry()
