import { test } from '@japa/runner'
import sinon from 'sinon'
import request from 'supertest'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import {
  hookRegistry,
  pluginRegistry,
  type HookListenerContext,
  type HooksFacade,
  type PluginCapability,
  type PluginHttpContext,
  type PluginManifest,
  type PluginStateService,
  type ServerPluginContext,
} from '@saas/plugins-core'
import type Tenant from '#models/tenant'
import type User from '#models/user'
import { pluginJobRegistry } from '#services/plugins/plugin_job_registry'
import { runPluginJobs } from '#services/plugins/plugin_job_runner'
import { truncateAllTables } from '../bootstrap.js'
import { mountPluginFixture, setPluginEnabled } from './helpers/plugin_fixtures.js'
import {
  BASE_URL,
  adminDb,
  createTenant,
  loginAndGetCookie,
} from './helpers/plugin_purchase_fixtures.js'

const CALLER = 'connection-caller'
const LISTENERS = ['connection-a', 'connection-b'] as const
/** Has no database capability */
const BLIND = 'connection-blind'
const PLUGIN_IDS = [CALLER, ...LISTENERS, BLIND]
const ESCALATED = `${CALLER}:escalated`
/** Only heard by the plugin without a client, for every tenant */
const ASKED = `${CALLER}:asked`
const CORE_CAPABILITIES: PluginCapability[] = ['core:hooks:define']
/** Connections of the pool of the API */
const POOL_SIZE = 10
const ENTRY_POINTS = ['public route', 'private route', 'job'] as const

type EntryPoint = (typeof ENTRY_POINTS)[number]
type Listener = (tenantDb: TransactionClientContract, payload: unknown) => Promise<void>
type Caller = (
  tenantDb: TransactionClientContract,
  hooks: HooksFacade,
  ctx: PluginHttpContext
) => Promise<void>
type Session = { pid: number; tenant: string; actor: string }

function manifestOf(
  pluginId: string,
  tier: 'B' | 'C',
  capabilities: PluginCapability[],
  definedHooks: string[] = []
): PluginManifest {
  return {
    pluginId,
    packageName: `@plugins/${pluginId}`,
    version: '1.0.0',
    tier,
    requestedCapabilities: capabilities.map((capability) => ({ capability, reason: 'Test' })),
    definedHooks,
  }
}

/** What each plugin does. The tests replace them */
let call: Caller = async () => {}
let listeners: Record<string, Listener | undefined> = {}
/** What the listeners without a client received after the arguments */
let blindContexts: unknown[] = []
let tenantlessListener: () => Promise<void> = async () => {}
let pluginState: PluginStateService

function register(context: ServerPluginContext): Promise<void> {
  const { routes, jobs, core } = context
  const run = (ctx: PluginHttpContext): Promise<void> =>
    call(ctx.tenantDb as TransactionClientContract, core!.forRequest(ctx).hooks!, ctx)
  const answer = async (ctx: PluginHttpContext): Promise<void> => {
    await run(ctx)
    ;(ctx as unknown as HttpContext).response.noContent()
  }
  jobs.register('run', run)
  void routes.post('/run', answer)
  return routes.post('/public/:tenantId/run', answer, { public: true })
}

await mountPluginFixture(
  manifestOf(
    CALLER,
    'C',
    ['app:routes', 'app:jobs', 'app:db:write', ...CORE_CAPABILITIES],
    [ESCALATED, ASKED]
  ),
  register,
  CORE_CAPABILITIES
)
for (const pluginId of LISTENERS) {
  await mountPluginFixture(
    manifestOf(pluginId, 'B', ['app:routes', 'app:db:write', 'ui:filter:nav']),
    (context) => {
      pluginState = context.pluginState
      for (const hook of [ESCALATED, 'team:updated']) {
        context.hooks.registerAction(hook, async (payload, listenerContext) => {
          const { tenantDb } = listenerContext as HookListenerContext
          await listeners[pluginId]?.(tenantDb as TransactionClientContract, payload)
        })
      }
      context.hooks.registerFilter('ui:nav:main', async (sections, _nav, listenerContext) => {
        const { tenantDb } = listenerContext as HookListenerContext
        await listeners[pluginId]?.(tenantDb as TransactionClientContract, 'navigation')
        return sections
      })
    }
  )
}
await mountPluginFixture(manifestOf(BLIND, 'B', ['app:routes']), ({ hooks }) => {
  hooks.registerAction(ESCALATED, (_payload, context) => {
    blindContexts.push(context)
  })
  hooks.registerAction(ASKED, () => tenantlessListener(), { tenantless: true })
})

test.group('Database client of plugin listeners', (group) => {
  let tenant: Tenant
  let owner: User

  group.each.setup(async () => {
    await truncateAllTables()
    call = async () => {}
    listeners = {}
    blindContexts = []
    tenantlessListener = async () => {}
    ;({ tenant, owner } = await createTenant())
    for (const pluginId of PLUGIN_IDS) {
      await setPluginEnabled(tenant, pluginId, true)
    }
  })
  group.each.teardown(() => sinon.restore())

  group.teardown(() => {
    pluginJobRegistry.unregister(CALLER)
    for (const pluginId of PLUGIN_IDS) {
      hookRegistry.removeAllPluginHooks(pluginId)
      pluginRegistry.unregister(pluginId)
    }
  })

  const enter: Record<EntryPoint, () => Promise<void>> = {
    'public route': async () => {
      await request(BASE_URL).post(`/api/v1/apps/${CALLER}/public/${tenant.id}/run`).expect(204)
    },
    'private route': async () => postPrivately(await loginAndGetCookie(owner.email)),
    'job': async () => {
      const [{ status }] = await runPluginJobs(pluginJobRegistry.list({ pluginId: CALLER }))
      if (status !== 'completed') throw new Error(`The job ended as ${status}`)
    },
  }

  async function postPrivately(cookies: string[]): Promise<void> {
    await request(BASE_URL)
      .post(`/api/v1/apps/${CALLER}/run`)
      .set('Cookie', cookies)
      .set('X-Tenant-ID', String(tenant.id))
      .expect(204)
  }

  /** The tests may connect as a superuser, which bypasses RLS: production uses this role */
  async function useRuntimeRole(client: TransactionClientContract): Promise<void> {
    await client.rawQuery('SET LOCAL ROLE app_user')
  }

  /** Write a row of the tenant: the policy of this table only compares the tenant */
  async function write(client: TransactionClientContract, title: string): Promise<void> {
    await client.rawQuery(
      `INSERT INTO notifications (tenant_id, recipient_id, type, title, created_at)
       VALUES (?, ?, 'test', ?, NOW())`,
      [tenant.id, owner.id, title]
    )
  }

  async function written(): Promise<string[]> {
    const rows = await adminDb().from('notifications').orderBy('id')
    return rows.map(({ title }) => title)
  }

  async function readSession(client: TransactionClientContract): Promise<Session> {
    const { rows } = await client.rawQuery(
      `SELECT pg_backend_pid() AS pid, current_setting('app.tenant_id') AS tenant,
              current_setting('app.user_id') AS actor`
    )
    return rows[0]
  }

  async function renameTenant(): Promise<void> {
    await request(BASE_URL)
      .put(`/api/v1/tenants/${tenant.id}`)
      .set('Cookie', await loginAndGetCookie(owner.email))
      .set('X-Tenant-ID', String(tenant.id))
      .send({ name: 'Renamed' })
      .expect(200)
  }

  test('a {$self} and its listeners share one connection, tenant and actor')
    .with([...ENTRY_POINTS])
    .run(async ({ assert }, entryPoint) => {
      let own: Session | undefined
      const seen: Session[] = []
      let opened = -1
      for (const pluginId of LISTENERS) {
        listeners[pluginId] = async (tenantDb) => {
          seen.push(await readSession(tenantDb))
          assert.isTrue(await pluginState.isEnabledForTenant(tenant.id))
        }
      }
      call = async (tenantDb, hooks) => {
        own = await readSession(tenantDb)
        const transaction = sinon.spy(db, 'transaction')
        const connection = sinon.spy(db, 'connection')
        const outcome = await hooks.dispatchAction(ESCALATED, {})
        opened = transaction.callCount + connection.callCount
        transaction.restore()
        connection.restore()
        assert.deepEqual(outcome, { succeeded: 3, failed: 0 })
      }

      await enter[entryPoint]()

      assert.deepEqual(seen, [own, own])
      assert.equal(own!.tenant, String(tenant.id))
      assert.equal(own!.actor, entryPoint === 'private route' ? String(owner.id) : '')
      // Neither for a listener nor for the check of the enabled plugins
      assert.equal(opened, 0)
      // Without a database capability there is no client
      assert.deepEqual(blindContexts, [{}])
    })

  test('a listener that {failure} only loses its own work')
    .with([
      { failure: 'throws after writing', query: null },
      { failure: 'lets a failed query through', query: 'throw' },
      { failure: 'ignores a failed query', query: 'ignore' },
    ])
    .run(async ({ assert }, { query }) => {
      listeners[LISTENERS[0]] = async (tenantDb) => {
        await write(tenantDb, 'lost')
        if (!query) throw new Error('listener failed')
        try {
          await tenantDb.rawQuery('SELECT * FROM plugin_missing_table')
        } catch (error) {
          if (query === 'throw') throw error
        }
      }
      listeners[LISTENERS[1]] = (tenantDb) => write(tenantDb, 'second listener')
      let outcome: unknown
      call = async (tenantDb, hooks) => {
        await useRuntimeRole(tenantDb)
        await write(tenantDb, 'before')
        outcome = await hooks.dispatchAction(ESCALATED, {})
        await write(tenantDb, 'after')
      }
      await adminDb().from('plugin_states').where('plugin_id', BLIND).delete()

      await enter['public route']()

      assert.deepEqual(outcome, { succeeded: 1, failed: 1 })
      assert.deepEqual(await written(), ['before', 'second listener', 'after'])
    })

  test('the work of the listeners is undone with the request', async ({ assert }) => {
    listeners[LISTENERS[0]] = (tenantDb) => write(tenantDb, 'listener')
    call = async (_tenantDb, hooks, ctx) => {
      await hooks.dispatchAction(ESCALATED, {})
      ;(ctx as unknown as HttpContext).requestFailed = true
    }

    await enter['public route']()

    assert.deepEqual(await written(), [])
  })

  test('queries that a {$self} runs in parallel keep its tenant and actor')
    .with([...ENTRY_POINTS])
    .run(async ({ assert }, entryPoint) => {
      const other = await createTenant()
      const seen = new Set<string>()
      const observe = async (client: TransactionClientContract): Promise<void> => {
        const { tenant: boundTo, actor } = await readSession(client)
        const { rows } = await client.rawQuery('SELECT tenant_id FROM tenant_memberships')
        const tenantIds = new Set(rows.map((row: { tenant_id: number }) => row.tenant_id))
        seen.add(JSON.stringify([boundTo, actor, tenantIds.has(other.tenant.id)]))
      }
      for (const pluginId of LISTENERS) {
        listeners[pluginId] = async (tenantDb) => {
          for (let i = 0; i < 5; i++) await observe(tenantDb)
          await pluginState.isEnabledForTenant(tenant.id)
        }
      }
      call = async (tenantDb, hooks) => {
        await useRuntimeRole(tenantDb)
        const observeOften = async (): Promise<void> => {
          for (let i = 0; i < 20; i++) await observe(tenantDb)
        }
        await Promise.all([
          hooks.dispatchAction(ESCALATED, {}),
          observeOften(),
          pluginState.isEnabledForTenant(other.tenant.id),
          hooks.dispatchAction(ESCALATED, {}),
        ])
      }

      await enter[entryPoint]()

      const actor = entryPoint === 'private route' ? String(owner.id) : ''
      assert.deepEqual([...seen], [JSON.stringify([String(tenant.id), actor, false])])
    })

  test('more parallel requests than connections do not wait for each other', async ({ assert }) => {
    const cookies = await loginAndGetCookie(owner.email)
    const pool = db.manager.get('postgres')!.connection!.pool!
    const everyConnectionIsTaken = Promise.withResolvers<void>()
    let holding = 0
    let mostUsed = 0
    for (const pluginId of LISTENERS) {
      listeners[pluginId] = async (tenantDb) => {
        await write(tenantDb, pluginId)
        mostUsed = Math.max(mostUsed, pool.numUsed())
      }
    }
    call = async (_tenantDb, hooks) => {
      if (++holding === POOL_SIZE) everyConnectionIsTaken.resolve()
      await everyConnectionIsTaken.promise
      const outcome = await hooks.dispatchAction(ESCALATED, {})
      assert.deepEqual(outcome, { succeeded: 3, failed: 0 })
    }

    await Promise.all(Array.from({ length: POOL_SIZE + 5 }, () => postPrivately(cookies)))

    assert.equal(mostUsed, POOL_SIZE)
    assert.lengthOf(await written(), (POOL_SIZE + 5) * LISTENERS.length)
  }).timeout(15_000)

  test('more parallel {$self} than connections can ask about another tenant')
    .with(['routes', 'tenantless listeners'] as const)
    .run(async ({ assert }, asker) => {
      const other = await createTenant()
      await setPluginEnabled(other.tenant, LISTENERS[1], true)
      const cookies = await loginAndGetCookie(owner.email)
      const everyConnectionIsTaken = Promise.withResolvers<void>()
      const answers: boolean[] = []
      let holding = 0
      const ask = async (): Promise<void> => {
        answers.push(await pluginState.isEnabledForTenant(other.tenant.id))
      }
      tenantlessListener = ask
      call = async (_tenantDb, hooks) => {
        if (++holding === POOL_SIZE) everyConnectionIsTaken.resolve()
        await everyConnectionIsTaken.promise
        if (asker === 'routes') return ask()
        assert.deepEqual(await hooks.dispatchAction(ASKED, {}), { succeeded: 1, failed: 0 })
      }

      await Promise.all(Array.from({ length: POOL_SIZE + 5 }, () => postPrivately(cookies)))

      assert.deepEqual(answers, Array(POOL_SIZE + 5).fill(true))
    })
    .timeout(15_000)

  test('a listener that opens its own transaction still works', async ({ assert }) => {
    listeners[LISTENERS[0]] = async () => {
      await db.transaction(async (trx) => {
        await trx.rawQuery("SELECT set_config('app.tenant_id', ?, true)", [String(tenant.id)])
        await write(trx, 'own transaction')
      })
    }
    call = async (_tenantDb, hooks) => {
      assert.deepEqual(await hooks.dispatchAction(ESCALATED, {}), { succeeded: 3, failed: 0 })
    }

    await enter['public route']()

    assert.deepEqual(await written(), ['own transaction'])
  })

  test('a {$self} waits for a dispatch it did not await')
    .with([...ENTRY_POINTS])
    .run(async ({ assert }, entryPoint) => {
      for (const pluginId of LISTENERS) {
        listeners[pluginId] = async (tenantDb) => {
          await tenantDb.rawQuery('SELECT pg_sleep(0.05)')
          await write(tenantDb, pluginId)
        }
      }
      call = async (_tenantDb, hooks) => {
        void hooks.dispatchAction(ESCALATED, {})
      }

      await enter[entryPoint]()

      assert.deepEqual(await written(), [...LISTENERS])
    })

  test('a nested transaction of a {$self} waits for a dispatch it did not await')
    .with([...ENTRY_POINTS])
    .run(async ({ assert }, entryPoint) => {
      listeners[LISTENERS[0]] = async (tenantDb) => {
        await write(tenantDb, 'first')
        await new Promise((resolve) => setTimeout(resolve, 50))
        await write(tenantDb, 'second')
      }
      call = async (tenantDb, hooks) => {
        await tenantDb.transaction(async () => {
          void hooks.dispatchAction(ESCALATED, {})
        })
        await write(tenantDb, 'after')
      }

      await enter[entryPoint]()

      assert.deepEqual(await written(), ['first', 'second', 'after'])
    })

  test('a dispatch inside a nested transaction belongs to it', async ({ assert }) => {
    listeners[LISTENERS[0]] = (tenantDb) =>
      tenantDb.transaction((nested) => write(nested, 'listener'))
    call = async (tenantDb, hooks) => {
      await tenantDb.transaction(async (nested) => {
        await nested.transaction(() => hooks.dispatchAction(ESCALATED, {}))
      })
      await tenantDb
        .transaction(async () => {
          await hooks.dispatchAction(ESCALATED, {})
          throw new Error('undo')
        })
        .catch(() => {})
    }

    await enter['public route']()

    assert.deepEqual(await written(), ['listener'])
  }).timeout(5000)

  test('a dispatch after the end of the request gets its own transaction', async ({ assert }) => {
    const seen: Session[] = []
    listeners[LISTENERS[0]] = async (tenantDb) => {
      await write(tenantDb, 'late')
      seen.push(await readSession(tenantDb))
    }
    let facade: HooksFacade
    call = async (_tenantDb, hooks) => {
      facade = hooks
    }

    await enter['private route']()
    const outcome = await facade!.dispatchAction(ESCALATED, {})

    assert.deepEqual(outcome, { succeeded: 3, failed: 0 })
    assert.deepEqual(await written(), ['late'])
    assert.equal(seen[0].tenant, String(tenant.id))
    assert.equal(seen[0].actor, '')
  })

  test('the listeners of a core event share one transaction after the commit', async ({
    assert,
  }) => {
    const seen: Array<Session & { name: string }> = []
    const { promise: done, resolve } = Promise.withResolvers<void>()
    const observe = async (tenantDb: TransactionClientContract): Promise<void> => {
      await useRuntimeRole(tenantDb)
      const { name } = await adminDb().from('tenants').where('id', tenant.id).firstOrFail()
      seen.push({ ...(await readSession(tenantDb)), name })
    }
    listeners[LISTENERS[0]] = async (tenantDb) => {
      await observe(tenantDb)
      await write(tenantDb, 'lost')
      throw new Error('listener failed')
    }
    listeners[LISTENERS[1]] = async (tenantDb) => {
      await observe(tenantDb)
      await write(tenantDb, 'second listener')
      resolve()
    }

    await renameTenant()
    await done

    await waitUntil(async () => {
      const titles = await written()
      return titles.length > 0
    })
    assert.deepEqual(await written(), ['second listener'])
    assert.lengthOf(seen, 2)
    assert.deepEqual(seen[0], seen[1])
    assert.include(seen[0], { tenant: String(tenant.id), actor: '', name: 'Renamed' })
  })

  test('core events whose listeners open a second connection do not exhaust the pool', async ({
    assert,
  }) => {
    listeners[LISTENERS[0]] = async () => {
      await db.transaction(async (trx) => {
        await trx.rawQuery("SELECT set_config('app.tenant_id', ?, true), pg_sleep(0.02)", [
          String(tenant.id),
        ])
        await write(trx, 'own transaction')
      })
    }

    await Promise.all(
      Array.from({ length: POOL_SIZE * 2 }, () =>
        hookRegistry.doAction('team:updated', { tenantId: tenant.id })
      )
    )

    assert.lengthOf(await written(), POOL_SIZE * 2)
  }).timeout(15_000)

  test('navigation filters run on the connection of the request', async ({ assert }) => {
    await owner.merge({ currentTenantId: tenant.id }).save()
    const cookies = await loginAndGetCookie(owner.email)
    const seen: Session[] = []
    listeners[LISTENERS[0]] = async (tenantDb) => {
      seen.push(await readSession(tenantDb))
    }

    await Promise.all(
      Array.from({ length: POOL_SIZE * 2 }, () =>
        request(BASE_URL).get('/api/v1/navigation/model').set('Cookie', cookies).expect(200)
      )
    )

    assert.isAtLeast(seen.length, POOL_SIZE * 2)
    for (const { tenant: boundTo, actor } of seen) {
      assert.deepEqual([boundTo, actor], [String(tenant.id), String(owner.id)])
    }
  }).timeout(15_000)
})

async function waitUntil(condition: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 40 && !(await condition()); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}
