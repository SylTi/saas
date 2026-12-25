/**
 * Plugin Job Runner
 *
 * Runs plugin background jobs, once per tenant that has the plugin enabled. Started by
 * `node ace plugins:run-jobs`, never by the API itself.
 */

import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { hookRegistry, pluginRegistry, type PluginJobContext } from '@saas/plugins-core'
import PluginState from '#models/plugin_state'
import { systemOps } from '#services/system_operation_service'
import { trackBackgroundWork, waitForBackgroundWork } from '#utils/background_work'
import { createConcurrencyLimit } from '#utils/concurrency_limit'
import { setTenantOnlyRlsContext } from '#utils/rls_context'
import { runInRlsTransaction } from '#utils/rls_transaction'
import type { PluginJob } from './plugin_job_registry.js'
import { createPluginContext, trustPluginJobContext } from './routes_registrar.js'

/** For one tenant in one run of a job, with the work its handler started without awaiting it */
const TENANT_TIME_LIMIT_MS = 2 * 60 * 1000

/**
 * Tenants of a job that run at the same time. The pool of this process has 10 connections:
 * one holds the lock, each tenant holds one and may need a second for the hooks and audit
 * events it starts, and one is left to end the connection of a tenant that hangs.
 */
export const MAX_PARALLEL_TENANTS = 4

/** Older servers cannot wait for a connection to end, see endConnection() */
const MIN_POSTGRES_VERSION = 14

type TimeLimit = {
  passed: boolean
  /** Rejects once the limit has passed */
  expired: Promise<never>
}

export type PluginJobResult = {
  pluginId: string
  name: string
  /**
   * - completed: ran for every tenant
   * - failed: failed or passed the time limit for at least one tenant, or could not go on
   * - locked: another process is running it
   * - inactive: the plugin is not active
   */
  status: 'completed' | 'failed' | 'locked' | 'inactive'
}

/**
 * Run jobs one after the other. A job that fails does not stop the next ones.
 *
 * @throws Error if the database server cannot enforce the time limit
 */
export async function runPluginJobs(
  jobs: PluginJob[],
  timeLimitMs: number = TENANT_TIME_LIMIT_MS
): Promise<PluginJobResult[]> {
  await assertServerSupported()
  hookRegistry.setActionTracker(trackBackgroundWork)

  const results: PluginJobResult[] = []
  for (const job of jobs) {
    results.push({ pluginId: job.pluginId, name: job.name, status: await runJob(job, timeLimitMs) })
  }
  return results
}

async function assertServerSupported(): Promise<void> {
  const { rows } = await db.rawQuery<{ rows: Array<{ version: number }> }>(
    "SELECT current_setting('server_version_num')::int / 10000 AS version"
  )
  if (rows[0].version < MIN_POSTGRES_VERSION) {
    throw new Error(
      `Plugin jobs need PostgreSQL ${MIN_POSTGRES_VERSION} or later, the server runs ${rows[0].version}`
    )
  }
}

async function runJob(job: PluginJob, timeLimitMs: number): Promise<PluginJobResult['status']> {
  const { pluginId, name } = job
  if (pluginRegistry.get(pluginId)?.status !== 'active') {
    logger.warn({ pluginId, job: name }, 'Plugin job skipped: the plugin is not active')
    return 'inactive'
  }

  try {
    return await withJobLock(job, (assertLocked) =>
      runForEnabledTenants(job, timeLimitMs, assertLocked)
    )
  } catch (error) {
    logger.error({ err: error, pluginId, job: name }, 'Plugin job failed')
    return 'failed'
  }
}

/**
 * Hold a lock on the job for the whole run. It belongs to a transaction, so PostgreSQL
 * releases it when the run ends or the process dies, also behind a connection pooler.
 */
async function withJobLock(
  { pluginId, name }: PluginJob,
  run: (assertLocked: () => Promise<void>) => Promise<PluginJobResult['status']>
): Promise<PluginJobResult['status']> {
  return db.transaction(async (trx) => {
    // This connection does nothing while the tenants run
    await allowIdleTransaction(trx)
    const { rows } = await trx.rawQuery<{ rows: Array<{ locked: boolean }> }>(
      'SELECT pg_try_advisory_xact_lock(hashtextextended(?, 0)) AS locked',
      [`plugin_job:${pluginId}:${name}`]
    )
    if (!rows[0].locked) {
      logger.info({ pluginId, job: name }, 'Plugin job skipped: another process is running it')
      return 'locked'
    }
    return run(async () => {
      // Fails when the connection was lost, and the lock with it
      await trx.rawQuery('SELECT 1')
    })
  })
}

/**
 * Keep the server from ending a transaction that waits for something else than the database.
 */
async function allowIdleTransaction(trx: TransactionClientContract): Promise<void> {
  await trx.rawQuery('SET LOCAL idle_in_transaction_session_timeout = 0')
}

/**
 * Run a callback that checks the time limit it is given.
 */
async function withTimeLimit<T>(
  timeLimitMs: number,
  run: (limit: TimeLimit) => Promise<T>
): Promise<T> {
  const { promise: expired, reject } = Promise.withResolvers<never>()
  // Nothing may be waiting for it when it rejects
  expired.catch(() => {})
  const limit: TimeLimit = { passed: false, expired }
  const timer = setTimeout(() => {
    limit.passed = true
    reject(new Error(`Time limit of ${timeLimitMs} ms passed`))
  }, timeLimitMs)
  try {
    return await run(limit)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Waits for the tenants in progress in every case: the lock must cover them.
 *
 * @param assertLocked - Rejects when another process may be running the job by now
 */
async function runForEnabledTenants(
  job: PluginJob,
  timeLimitMs: number,
  assertLocked: () => Promise<void>
): Promise<PluginJobResult['status']> {
  const limitParallel = createConcurrencyLimit(MAX_PARALLEL_TENANTS)
  const tenantIds = await listEnabledTenants(job.pluginId)
  const runs = await Promise.allSettled(
    tenantIds.map((tenantId) =>
      limitParallel(async () => {
        await assertLocked()
        return tryTenant(job, tenantId, timeLimitMs)
      })
    )
  )

  const lockLost = runs.find((run) => run.status === 'rejected')
  if (lockLost) {
    throw lockLost.reason
  }
  return runs.every((run) => run.status === 'fulfilled' && run.value) ? 'completed' : 'failed'
}

/**
 * Returns false when the job failed for the tenant or passed the time limit.
 */
async function tryTenant(job: PluginJob, tenantId: number, timeLimitMs: number): Promise<boolean> {
  const { pluginId, name } = job
  try {
    await withTimeLimit(timeLimitMs, (limit) =>
      waitForBackgroundWork(
        () =>
          runInRlsTransaction(
            (trx) => setTenantOnlyRlsContext(trx, tenantId),
            (trx) => runForTenant(job, tenantId, trx, limit)
          ),
        limit.expired
      )
    )
    return true
  } catch (error) {
    logger.error({ err: error, pluginId, job: name, tenantId }, 'Plugin job failed for a tenant')
    return false
  }
}

/**
 * In random order: when runs are cut short, by the scheduler for example, the same tenants
 * must not be left out every time.
 */
async function listEnabledTenants(pluginId: string): Promise<number[]> {
  return systemOps.withSystemContext(async (trx) => {
    const states = await PluginState.query({ client: trx })
      .where('plugin_id', pluginId)
      .where('enabled', true)
      .orderByRaw('random()')
    return states.map((state) => state.tenantId)
  })
}

async function runForTenant(
  job: PluginJob,
  tenantId: number,
  trx: TransactionClientContract,
  limit: TimeLimit
): Promise<void> {
  // The handler may wait for an outbound request. The time limit bounds it instead.
  await allowIdleTransaction(trx)
  // Read again: the tenant may have disabled the plugin since the run started
  const state = await PluginState.query({ client: trx })
    .where('tenant_id', tenantId)
    .where('plugin_id', job.pluginId)
    .where('enabled', true)
    .first()
  if (!state) {
    return
  }
  const { rows } = await trx.rawQuery<{ rows: Array<{ pid: number }> }>(
    'SELECT pg_backend_pid() AS pid'
  )
  try {
    await Promise.race([job.handler(createJobContext(job, state, trx)), limit.expired])
  } catch (error) {
    if (limit.passed) {
      await endConnection(rows[0].pid)
    }
    throw error
  }
}

/**
 * Close the connection of a tenant transaction from the outside. JavaScript cannot stop the
 * handler, and a rollback would wait for the query it is running. Wait until the connection
 * has ended (5 seconds at most): the rollback would otherwise put it back in the pool, where
 * the next tenant could take it just before it closes. A failure is only logged: the error
 * to report is the time limit.
 */
async function endConnection(pid: number): Promise<void> {
  try {
    await db.rawQuery('SELECT pg_terminate_backend(?, 5000)', [pid])
  } catch (error) {
    logger.error({ err: error, pid }, 'Could not close the connection of a plugin job')
  }
}

function createJobContext(
  { pluginId, name }: PluginJob,
  { tenantId, config }: PluginState,
  tenantDb: TransactionClientContract
): PluginJobContext {
  const context: PluginJobContext = {
    jobName: name,
    tenant: { id: tenantId },
    tenantDb,
    plugin: {
      id: pluginId,
      tenantId,
      grantedCapabilities: pluginRegistry.get(pluginId)?.grantedCapabilities ?? [],
      state: { config },
    },
    logger: logger.child({ pluginId, job: name, tenantId }),
  }
  trustPluginJobContext(context, tenantId)
  return createPluginContext(context, pluginId)
}
