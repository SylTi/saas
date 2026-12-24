import { setTimeout } from 'node:timers/promises'
import { test } from '@japa/runner'
import sinon from 'sinon'
import ace from '@adonisjs/core/services/ace'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import {
  hookRegistry,
  pluginRegistry,
  type PluginCapability,
  type PluginJobContext,
  type PluginManifest,
} from '@saas/plugins-core'
import { auditEventBus } from '#services/audit_event_bus'
import { auditEventEmitter } from '#services/audit_event_emitter'
import { createCoreFacadeFactory } from '#services/plugins/core_facade_factory'
import { detachActionHandler } from '#services/plugins/plugin_hook_capabilities'
import { pluginJobRegistry, type PluginJobHandler } from '#services/plugins/plugin_job_registry'
import {
  MAX_PARALLEL_TENANTS,
  runPluginJobs,
  type PluginJobResult,
} from '#services/plugins/plugin_job_runner'
import { createAuditAdapter } from '#services/plugins/plugin_route_mounter'
import PluginsRunJobs from '../../commands/plugins_run_jobs.js'
import { truncateAllTables } from '../bootstrap.js'
import { runAce } from './helpers/before_booted.js'
import { adminDb, createTenant } from './helpers/plugin_purchase_fixtures.js'

const PLUGIN_ID = 'jobs-demo'

const manifest: PluginManifest = {
  pluginId: PLUGIN_ID,
  packageName: `@plugins/${PLUGIN_ID}`,
  version: '1.0.0',
  tier: 'C',
  displayName: 'Jobs demo',
  description: 'Jobs demo',
  requestedCapabilities: [],
}

function activatePlugin(capabilities: PluginCapability[] = ['app:jobs', 'app:db:write']): void {
  pluginRegistry.register(manifest)
  pluginRegistry.grantCapabilities(PLUGIN_ID, capabilities)
  pluginRegistry.setStatus(PLUGIN_ID, 'active')
}

async function createTenantWithPlugin(enabled = true, config: object = {}): Promise<number> {
  const { tenant } = await createTenant()
  await adminDb().table('plugin_states').insert({
    tenant_id: tenant.id,
    plugin_id: PLUGIN_ID,
    version: '1.0.0',
    enabled,
    config,
  })
  return tenant.id
}

async function createTenantsWithPlugin(count: number): Promise<void> {
  for (let created = 0; created < count; created++) await createTenantWithPlugin()
}

/** Register a job and run it on its own. */
async function run(name: string, handler: PluginJobHandler): Promise<PluginJobResult['status']> {
  pluginJobRegistry.register(PLUGIN_ID, name, handler)
  const [result] = await runPluginJobs(pluginJobRegistry.list({ pluginId: PLUGIN_ID, name }))
  return result.status
}

async function runCommand(argv: string[]): Promise<PluginsRunJobs> {
  const command = await ace.create(PluginsRunJobs, argv)
  await command.exec()
  return command
}

test.group('Plugin jobs', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.setup(async () => {
    await truncateAllTables()
    ace.ui.switchMode('raw')
    activatePlugin()

    return () => {
      sandbox.restore()
      ace.ui.switchMode('normal')
      pluginJobRegistry.unregister(PLUGIN_ID)
      pluginRegistry.unregister(PLUGIN_ID)
    }
  })

  test('runs once per tenant that has the plugin enabled, in its context', async ({ assert }) => {
    const first = await createTenantWithPlugin(true, { days: 3 })
    await createTenantWithPlugin(false)
    await createTenant()
    const second = await createTenantWithPlugin()
    const runs: object[] = []

    const status = await run('cleanup', async (job) => {
      const trx = job.tenantDb as TransactionClientContract
      const { rows } = await trx.rawQuery(
        "SELECT current_setting('app.tenant_id') AS tenant, current_setting('app.user_id') AS usr"
      )
      runs.push({ id: job.tenant.id, config: job.plugin.state?.config, ...rows[0] })
    })

    assert.equal(status, 'completed')
    assert.sameDeepMembers(runs, [
      { id: first, config: { days: 3 }, tenant: String(first), usr: '' },
      { id: second, config: {}, tenant: String(second), usr: '' },
    ])
  })

  test('skips a tenant that disables the plugin during the run', async ({ assert }) => {
    await createTenantsWithPlugin(MAX_PARALLEL_TENANTS + 1)
    const tenants: number[] = []
    const disabled = Promise.withResolvers<void>()

    await run('cleanup', async (job) => {
      tenants.push(job.tenant.id)
      if (tenants.length === MAX_PARALLEL_TENANTS) {
        await adminDb()
          .from('plugin_states')
          .whereNotIn('tenant_id', tenants)
          .update({ enabled: false })
        disabled.resolve()
      }
      await disabled.promise
    })

    assert.lengthOf(tenants, MAX_PARALLEL_TENANTS)
  })

  test('a second run is refused while the first one is in progress', async ({ assert }) => {
    await createTenantWithPlugin()
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    let runs = 0
    pluginJobRegistry.register(PLUGIN_ID, 'slow', async () => {
      runs++
      started.resolve()
      await finish.promise
    })
    pluginJobRegistry.register(PLUGIN_ID, 'other', () => {})
    const jobs = pluginJobRegistry.list({ pluginId: PLUGIN_ID })

    const firstRun = runPluginJobs(jobs.slice(0, 1))
    await started.promise
    const overlapping = await runPluginJobs(jobs)
    finish.resolve()

    assert.deepEqual(
      overlapping.map(({ status }) => status),
      ['locked', 'completed']
    )
    const [first] = await firstRun
    assert.equal(first.status, 'completed')
    assert.equal(runs, 1)

    const [next] = await runPluginJobs(jobs)
    assert.equal(next.status, 'completed')
    assert.equal(runs, 2)
  })

  test('a failure is logged, undone, and stops neither tenants nor jobs', async ({ assert }) => {
    const failing = await createTenantWithPlugin()
    const healthy = await createTenantWithPlugin()
    const log = sandbox.stub(logger, 'error')
    const rename = async (job: PluginJobContext): Promise<void> => {
      const trx = job.tenantDb as TransactionClientContract
      await trx.rawQuery("UPDATE plugin_states SET version = '2.0.0' WHERE tenant_id = ?", [
        job.tenant.id,
      ])
      if (job.tenant.id === failing) throw new Error('boom')
    }
    pluginJobRegistry.register(PLUGIN_ID, 'failing', rename)
    pluginJobRegistry.register(PLUGIN_ID, 'next', () => {})

    const results = await runPluginJobs(pluginJobRegistry.list({ pluginId: PLUGIN_ID }))

    assert.deepEqual(
      results.map(({ status }) => status),
      ['failed', 'completed']
    )
    const states = await adminDb().from('plugin_states').orderBy('tenant_id')
    assert.deepEqual(
      states.map((state) => [state.tenant_id, state.version]),
      [
        [failing, '1.0.0'],
        [healthy, '2.0.0'],
      ]
    )
    assert.isTrue(log.calledOnce)
    const [details] = log.firstCall.args as unknown as [Record<string, unknown>]
    assert.include(details, { pluginId: PLUGIN_ID, job: 'failing', tenantId: failing })
    assert.equal((details.err as Error).message, 'boom')
  })

  test('does not run the jobs of a quarantined plugin', async ({ assert }) => {
    await createTenantWithPlugin()
    pluginRegistry.quarantine(PLUGIN_ID, 'broken')
    const handler = sandbox.stub()

    assert.equal(await run('cleanup', handler), 'inactive')
    assert.isFalse(handler.called)
  })

  test('gives core services to the job, but no database without its capability', async ({
    assert,
  }) => {
    pluginRegistry.grantCapabilities(PLUGIN_ID, ['app:jobs', 'core:service:notifications:send'])
    const core = createCoreFacadeFactory({
      pluginId: PLUGIN_ID,
      manifest,
      deploymentGrantedCapabilities: new Set(['core:service:notifications:send']),
    })
    const emit = sandbox.spy(auditEventEmitter, 'emit')
    const { tenant, owner } = await createTenant()
    await adminDb()
      .table('plugin_states')
      .insert({ tenant_id: tenant.id, plugin_id: PLUGIN_ID, version: '1.0.0', enabled: true })

    const status = await run('notify', async (job) => {
      assert.throws(() => job.tenantDb, /does not have capability "app:db:read"/)
      await core.forRequest(job).notifications!.send({
        recipientId: owner.id,
        type: `${PLUGIN_ID}.done`,
        title: 'Done',
      })
      await createAuditAdapter(PLUGIN_ID).record(job, { action: 'ran', resourceType: 'job' })
    })

    assert.equal(status, 'completed')
    const notifications = await adminDb().from('notifications').where('recipient_id', owner.id)
    assert.lengthOf(notifications, 1)
    assert.equal(emit.lastCall.args[0].tenantId, tenant.id)
    assert.equal(emit.lastCall.args[0].meta?.action, 'ran')
  })

  test('a handler that never ends while {$self} is given up and frees its lock')
    .with(['idle', 'running a query'])
    .run(async ({ assert }, state) => {
      const enabled = [await createTenantWithPlugin(), await createTenantWithPlugin()]
      const log = sandbox.stub(logger, 'error')
      const tenants: number[] = []
      let tenantDb: TransactionClientContract | undefined
      pluginJobRegistry.register(PLUGIN_ID, 'hanging', async (job) => {
        tenants.push(job.tenant.id)
        // The tenant after the first one is healthy, whichever it is
        if (tenants.length === 2) return
        tenantDb = job.tenantDb as TransactionClientContract
        if (state === 'running a query') await tenantDb.rawQuery('SELECT pg_sleep(60)')
        await new Promise(() => {})
      })
      pluginJobRegistry.register(PLUGIN_ID, 'next', () => {})
      const jobs = pluginJobRegistry.list({ pluginId: PLUGIN_ID })

      const results = await runPluginJobs(jobs, 300)

      assert.deepEqual(
        results.map(({ status }) => status),
        ['failed', 'completed']
      )
      assert.sameMembers(tenants, enabled)
      assert.isTrue(log.calledOnce)
      const [details] = log.firstCall.args as unknown as [Record<string, unknown>]
      assert.include(details, { pluginId: PLUGIN_ID, job: 'hanging', tenantId: tenants[0] })
      await assert.rejects(() => tenantDb!.rawQuery('SELECT 1'))
      const { rows } = await adminDb().rawQuery(
        "SELECT 1 FROM pg_stat_activity WHERE state = 'active' AND query LIKE 'SELECT pg_sleep%' AND datname = current_database()"
      )
      assert.lengthOf(rows, 0)
      // The lock is free: the next run starts instead of answering "locked"
      const [again] = await runPluginJobs(jobs.slice(0, 1), 300)
      assert.equal(again.status, 'failed')
      assert.lengthOf(tenants, 4)
    })

  test('every tenant gets the whole time limit', async ({ assert }) => {
    // Together they need 1200 ms
    await createTenantsWithPlugin(MAX_PARALLEL_TENANTS * 4)
    pluginJobRegistry.register(PLUGIN_ID, 'slow', async () => {
      await setTimeout(300)
    })

    const [result] = await runPluginJobs(pluginJobRegistry.list({ pluginId: PLUGIN_ID }), 1000)

    assert.equal(result.status, 'completed')
  })

  test('healthy tenants do not wait for one that hangs', async ({ assert }) => {
    const healthy = MAX_PARALLEL_TENANTS * 2
    await createTenantsWithPlugin(healthy + 1)
    let calls = 0
    let finished = 0
    let finishedBeforeLimit = 0
    const log = sandbox.stub(logger, 'error').callsFake(() => {
      finishedBeforeLimit = finished
    })
    pluginJobRegistry.register(PLUGIN_ID, 'cleanup', async () => {
      calls++
      if (calls === 1) await new Promise(() => {})
      await setTimeout(20)
      finished++
    })

    const [result] = await runPluginJobs(pluginJobRegistry.list({ pluginId: PLUGIN_ID }), 1500)

    assert.equal(result.status, 'failed')
    assert.isTrue(log.calledOnce)
    assert.equal(finishedBeforeLimit, healthy)
  })

  test('runs several tenants at the same time, up to the maximum', async ({ assert }) => {
    await createTenantsWithPlugin(MAX_PARALLEL_TENANTS * 3)
    let running = 0
    let peak = 0
    let calls = 0

    const status = await run('cleanup', async () => {
      calls++
      running++
      peak = Math.max(peak, running)
      await setTimeout(50)
      running--
    })

    assert.equal(status, 'completed')
    assert.equal(calls, MAX_PARALLEL_TENANTS * 3)
    assert.equal(peak, MAX_PARALLEL_TENANTS)
  })

  test('a handler may leave its transaction idle longer than the server allows', async ({
    assert,
    cleanup,
  }) => {
    const tenantId = await createTenantWithPlugin()
    // Read by each new connection of the pool
    process.env.PGOPTIONS = '-c idle_in_transaction_session_timeout=200'
    await db.manager.close('postgres')
    cleanup(async () => {
      delete process.env.PGOPTIONS
      await db.manager.close('postgres')
    })
    const { rows } = await db.rawQuery('SHOW idle_in_transaction_session_timeout')
    assert.deepEqual(rows, [{ idle_in_transaction_session_timeout: '200ms' }])

    const status = await run('cleanup', async (job) => {
      const trx = job.tenantDb as TransactionClientContract
      await setTimeout(600)
      await trx.from('plugin_states').update({ version: '2.0.0' })
    })

    assert.equal(status, 'completed')
    const state = await adminDb().from('plugin_states').where('tenant_id', tenantId).first()
    assert.equal(state.version, '2.0.0')
  })

  test('tenants do not always run in the same order', async ({ assert }) => {
    await createTenantsWithPlugin(5)
    const first = new Set<number>()
    let started = false
    pluginJobRegistry.register(PLUGIN_ID, 'cleanup', (job) => {
      if (!started) first.add(job.tenant.id)
      started = true
    })

    // The same first tenant 20 times in a row: once in 5^19
    for (let attempt = 0; attempt < 20; attempt++) {
      started = false
      await runPluginJobs(pluginJobRegistry.list({ pluginId: PLUGIN_ID }))
    }

    assert.isAbove(first.size, 1)
  })

  test('a run that loses its lock stops before the next tenant', async ({ assert }) => {
    await createTenantsWithPlugin(MAX_PARALLEL_TENANTS + 1)
    const log = sandbox.stub(logger, 'error')
    const lockLost = Promise.withResolvers<void>()
    let calls = 0
    let finished = 0

    const status = await run('cleanup', async () => {
      calls++
      if (calls < MAX_PARALLEL_TENANTS) {
        await lockLost.promise
        await setTimeout(calls * 20)
        finished++
        return
      }
      const { rows } = await adminDb().rawQuery(
        `SELECT pg_terminate_backend(pid, 5000) AS ended FROM pg_locks
         WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`
      )
      assert.deepEqual(rows, [{ ended: true }])
      lockLost.resolve()
    })

    assert.equal(status, 'failed')
    assert.equal(calls, MAX_PARALLEL_TENANTS)
    // The run does not end before the tenants in progress
    assert.equal(finished, MAX_PARALLEL_TENANTS - 1)
    assert.isTrue(log.calledOnce)
  })

  test('refuses a server that cannot enforce the time limit', async ({ assert }) => {
    await createTenantWithPlugin()
    const handler = sandbox.stub()
    pluginJobRegistry.register(PLUGIN_ID, 'cleanup', handler)
    sandbox.stub(db, 'rawQuery').resolves({ rows: [{ version: 13 }] } as never)

    await assert.rejects(
      () => runPluginJobs(pluginJobRegistry.list({ pluginId: PLUGIN_ID })),
      'Plugin jobs need PostgreSQL 14 or later, the server runs 13'
    )
    const command = await runCommand([PLUGIN_ID])

    command.assertFailed()
    assert.isFalse(handler.called)
  })

  test('the connection of a handler that is given up never goes back to the pool', async ({
    assert,
  }) => {
    await createTenantWithPlugin()
    sandbox.stub(logger, 'error')
    pluginJobRegistry.register(PLUGIN_ID, 'hanging', () => new Promise(() => {}))
    const jobs = pluginJobRegistry.list({ pluginId: PLUGIN_ID })

    for (let attempt = 0; attempt < 10; attempt++) {
      const [result] = await runPluginJobs(jobs, 100)
      assert.equal(result.status, 'failed')
      // As many queries as the pool has connections, so that each of them is used
      await Promise.all(Array.from({ length: 10 }, () => db.rawQuery('SELECT pg_sleep(0.05)')))
    }
  }).timeout(20_000)

  test('the command waits for the hooks and audit events a job does not await', async ({
    assert,
    cleanup,
  }) => {
    pluginRegistry.grantCapabilities(PLUGIN_ID, ['app:jobs', 'core:hooks:define'])
    const tenantId = await createTenantWithPlugin()
    const hook = `${PLUGIN_ID}:done`
    const core = createCoreFacadeFactory({
      pluginId: PLUGIN_ID,
      manifest: { ...manifest, definedHooks: [hook] },
      deploymentGrantedCapabilities: new Set(['core:hooks:define']),
    })
    const finished: string[] = []
    const slowly = (name: string) => async (): Promise<void> => {
      await setTimeout(200)
      finished.push(name)
    }
    const subscription = auditEventBus.subscribe(slowly('audit subscriber'))
    const removals = [
      hookRegistry.registerAction(hook, slowly('plugin hook')),
      hookRegistry.addAction(
        'audit:record',
        PLUGIN_ID,
        detachActionHandler(PLUGIN_ID, 'audit:record', slowly('core hook'))
      ),
    ]
    cleanup(() => {
      auditEventBus.unsubscribe(subscription)
      for (const remove of removals) remove()
    })
    pluginJobRegistry.register(PLUGIN_ID, 'dispatch', (job) => {
      void core.forRequest(job).hooks!.dispatchAction(hook, { tenantId })
      void createAuditAdapter(PLUGIN_ID).record(job, { action: 'ran', resourceType: 'job' })
    })

    const command = await runCommand([PLUGIN_ID, 'dispatch'])

    command.assertSucceeded()
    assert.sameMembers(finished, ['plugin hook', 'audit subscriber', 'core hook'])
  })

  test('background work that never ends counts against the time limit', async ({
    assert,
    cleanup,
  }) => {
    await createTenantWithPlugin()
    const subscription = auditEventBus.subscribe(() => new Promise(() => {}))
    cleanup(() => {
      auditEventBus.unsubscribe(subscription)
    })
    pluginJobRegistry.register(PLUGIN_ID, 'audit', (job) =>
      createAuditAdapter(PLUGIN_ID).record(job, { action: 'ran', resourceType: 'job' })
    )

    const [result] = await runPluginJobs(pluginJobRegistry.list({ pluginId: PLUGIN_ID }), 300)

    assert.equal(result.status, 'failed')
  })

  test('the command exits although a plugin left a timer running', async ({ assert }) => {
    // Resolves only when the process exits by itself before the timeout of the helper
    const output = await runAce(
      ['plugins:run-jobs', PLUGIN_ID],
      `
      const { pluginRegistry } = await import('@saas/plugins-core')
      const { pluginJobRegistry } = await import('#services/plugins/plugin_job_registry')
      pluginRegistry.register(${JSON.stringify(manifest)})
      pluginRegistry.setStatus('${PLUGIN_ID}', 'active')
      pluginJobRegistry.register('${PLUGIN_ID}', 'cleanup', () => {})
      setInterval(() => {}, 1000)
      `
    )

    assert.include(output, `${PLUGIN_ID} cleanup: completed`)
  })

  test('the command runs the named job and reports failures', async ({ assert }) => {
    await createTenantWithPlugin()
    const cleanup = sandbox.stub()
    pluginJobRegistry.register(PLUGIN_ID, 'cleanup', cleanup)
    pluginJobRegistry.register(PLUGIN_ID, 'failing', () => {
      throw new Error('boom')
    })

    const one = await runCommand([PLUGIN_ID, 'cleanup'])
    one.assertSucceeded()
    assert.isTrue(cleanup.calledOnce)

    const all = await runCommand([PLUGIN_ID])
    all.assertExitCode(1)
    assert.isTrue(cleanup.calledTwice)

    const unknown = await runCommand([PLUGIN_ID, 'typo'])
    unknown.assertExitCode(1)
  })

  test('the command runs the jobs {$self}')
    .with(['without an extension', 'inside the extension'])
    .run(async ({ assert }, mode) => {
      await createTenantWithPlugin()
      const steps: string[] = []
      pluginJobRegistry.register(PLUGIN_ID, 'cleanup', () => {
        steps.push('job')
      })
      const aroundJobRun = async <T>(runJobs: () => Promise<T>): Promise<T> => {
        steps.push('before')
        const results = await runJobs()
        steps.push('after')
        return results
      }
      const extension = mode === 'inside the extension' ? { aroundJobRun } : null
      const prototype = PluginsRunJobs.prototype as unknown as {
        loadExtension(): Promise<unknown>
      }
      sandbox.stub(prototype, 'loadExtension').resolves(extension)

      const command = await runCommand([PLUGIN_ID])

      command.assertSucceeded()
      assert.deepEqual(steps, extension ? ['before', 'job', 'after'] : ['job'])
    })

  test('the command fails when the named plugin is quarantined', async ({ assert }) => {
    const handler = sandbox.stub()
    pluginJobRegistry.register(PLUGIN_ID, 'cleanup', handler)
    pluginRegistry.quarantine(PLUGIN_ID, 'broken manifest')

    const registered = await runCommand([PLUGIN_ID, 'cleanup'])
    registered.assertExitCode(1)

    // The boot service also removes the jobs of a plugin it quarantines
    pluginJobRegistry.unregister(PLUGIN_ID)
    const removed = await runCommand([PLUGIN_ID])
    removed.assertExitCode(1)
    assert.include(
      removed.logger
        .getLogs()
        .map(({ message }) => message)
        .join(),
      `Plugin ${PLUGIN_ID} is quarantined: broken manifest`
    )
    assert.isFalse(handler.called)
  })
})
