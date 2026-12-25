import { test } from '@japa/runner'
import request from 'supertest'
import {
  hookRegistry,
  pluginRegistry,
  type PluginCapability,
  type PluginManifest,
  type ServerPluginContext,
} from '@saas/plugins-core'
import type { HttpContext } from '@adonisjs/core/http'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import Notification from '#models/notification'
import type Tenant from '#models/tenant'
import type User from '#models/user'
import { truncateAllTables } from '../bootstrap.js'
import { mountPluginFixture, setPluginEnabled } from './helpers/plugin_fixtures.js'
import {
  BASE_URL,
  adminDb,
  createTenant,
  loginAndGetCookie,
} from './helpers/plugin_purchase_fixtures.js'

const SENDER = 'hook-sender'
const LISTENER = 'hook-listener'
const SUBMITTED = `${SENDER}:form.submitted`
const CORE_CAPABILITIES: PluginCapability[] = [
  'core:hooks:define',
  'core:service:notifications:send',
  'core:service:users:read',
]
const SENDER_CAPABILITIES: PluginCapability[] = [
  'app:routes',
  'app:db:read',
  'app:db:write',
  ...CORE_CAPABILITIES,
]

const senderManifest: PluginManifest = {
  pluginId: SENDER,
  packageName: `@plugins/${SENDER}`,
  version: '1.0.0',
  tier: 'C',
  requestedCapabilities: SENDER_CAPABILITIES.map((capability) => ({ capability, reason: 'Test' })),
  definedHooks: [SUBMITTED],
}
const listenerManifest: PluginManifest = {
  pluginId: LISTENER,
  packageName: `@plugins/${LISTENER}`,
  version: '1.0.0',
  tier: 'B',
  requestedCapabilities: [
    { capability: 'app:routes', reason: 'Test' },
    { capability: 'app:db:read', reason: 'Test' },
  ],
  features: { filtering: { defaultEnabled: true } },
}

/** Payloads the listener plugin received, by hook */
let received: Array<{ hook: string; payload: unknown }> = []
let listenerFails = false
/** What the opted-in listener was told about each tenant of `askedTenantIds` */
let answers: boolean[] = []
let askedTenantIds: number[] = []
/** What the listener answers when it is asked whether to deliver a notification */
let decide: (
  tenantDb: TransactionClientContract,
  isFilteringOn: () => Promise<boolean>
) => Promise<boolean> = async () => true
let deliveriesAsked: object[] = []

async function submit(ctx: HttpContext, { core }: ServerPluginContext): Promise<void> {
  const { hooks, notifications } = core!.forRequest(ctx)
  const outcome = await hooks!.dispatchAction(SUBMITTED, { formId: 1 })
  // In parallel, like a plugin that does not wait between two notifications
  const sent = await Promise.all(
    Array.from({ length: ctx.request.input('notifications', 1) }, () =>
      notifications!.send({
        recipientId: Number(ctx.request.input('ownerId')),
        type: `${SENDER}.submitted`,
        title: 'New answer',
      })
    )
  )
  const { rows } = await ctx.tenantDb!.rawQuery(
    "SELECT current_setting('app.tenant_id', true) AS tenant, current_setting('app.user_id', true) AS actor"
  )
  if (ctx.request.input('fail')) {
    throw new Error('submission failed')
  }
  ctx.response.created({ data: { outcome, sent, ...rows[0] } })
}

async function registerSender(context: ServerPluginContext): Promise<void> {
  const { routes, core, authTokens } = context
  await routes.post(
    '/public/:tenantId/submit',
    (ctx) => submit(ctx as unknown as HttpContext, context),
    { public: true }
  )
  await routes.get(
    '/public/:tenantId/members',
    async (ctx) => {
      await core!.forRequest(ctx).users!.search('example')
    },
    { public: true }
  )
  await routes.get(
    '/public/:tenantId/tokens',
    async (ctx) => {
      await authTokens.listTokens(ctx)
    },
    { public: true }
  )
  await routes.get(
    '/public/status',
    (ctx) => {
      const { hooks, notifications, users } = core!.forRequest(ctx)
      const available = [hooks, notifications, users, ctx.tenantDb].filter(Boolean).length
      ;(ctx as unknown as HttpContext).response.ok({ data: { available } })
    },
    { public: true, tenantless: true }
  )
}

function registerListener({ hooks, pluginState, featurePolicy }: ServerPluginContext): void {
  hooks.registerAction(
    'team:created',
    async (payload) => {
      for (const tenantId of askedTenantIds) {
        answers.push(await pluginState.isEnabledForTenant(tenantId))
      }
      received.push({ hook: 'team:created (tenantless)', payload })
    },
    { tenantless: true, priority: 100 }
  )
  hooks.registerFilter('notification:deliver', async (_deliver, notification, { tenantDb }) => {
    deliveriesAsked.push(notification)
    return decide(tenantDb as TransactionClientContract, () =>
      featurePolicy.has('filtering', { tenant: { id: notification.tenantId } })
    )
  })
  for (const hook of [SUBMITTED, 'team:updated', 'team:created']) {
    hooks.registerAction(hook, (payload) => {
      if (listenerFails) {
        throw new Error('listener failed')
      }
      received.push({ hook, payload })
    })
  }
}

await mountPluginFixture(senderManifest, registerSender, CORE_CAPABILITIES)
await mountPluginFixture(listenerManifest, registerListener)

test.group('Plugin hooks and public tenant routes', (group) => {
  let tenant: Tenant
  let owner: User

  group.each.setup(async () => {
    await truncateAllTables()
    received = []
    listenerFails = false
    answers = []
    askedTenantIds = []
    decide = async () => true
    deliveriesAsked = []
    ;({ tenant, owner } = await createTenant())
  })

  group.teardown(() => {
    for (const pluginId of [SENDER, LISTENER]) {
      hookRegistry.removeAllPluginHooks(pluginId)
      pluginRegistry.unregister(pluginId)
    }
  })

  function submitForm(body: object = {}): request.Test {
    return request(BASE_URL)
      .post(`/api/v1/apps/${SENDER}/public/${tenant.id}/submit`)
      .send({ ownerId: owner.id, ...body })
  }

  async function waitForEvent(): Promise<void> {
    for (let attempt = 0; attempt < 40 && received.length === 0; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }

  async function countNotifications(): Promise<number> {
    const rows = await Notification.query({ client: adminDb() }).where('tenant_id', tenant.id)
    return rows.length
  }

  test('an anonymous submission fires the hook and notifies a member', async ({ assert }) => {
    await setPluginEnabled(tenant, SENDER, true)
    await setPluginEnabled(tenant, LISTENER, true)

    const response = await submitForm()

    assert.equal(response.status, 201)
    assert.deepEqual(response.body.data, {
      outcome: { succeeded: 1, failed: 0 },
      sent: [{ status: 'delivered' }],
      tenant: String(tenant.id),
      actor: '',
    })
    assert.deepEqual(received, [{ hook: SUBMITTED, payload: { formId: 1 } }])
    assert.equal(await countNotifications(), 1)
  })

  test('a listener suppresses a notification', async ({ assert }) => {
    await setPluginEnabled(tenant, SENDER, true)
    await setPluginEnabled(tenant, LISTENER, true)
    let boundTo: unknown
    decide = async (tenantDb) => {
      const { rows } = await tenantDb.rawQuery("SELECT current_setting('app.tenant_id') AS tenant")
      boundTo = rows[0].tenant
      return false
    }

    const response = await submitForm()

    assert.equal(response.status, 201)
    assert.deepEqual(response.body.data.sent, [{ status: 'suppressed' }])
    assert.equal(await countNotifications(), 0)
    assert.deepEqual(deliveriesAsked, [
      { tenantId: tenant.id, recipientId: owner.id, type: `${SENDER}.submitted` },
    ])
    assert.equal(boundTo, String(tenant.id))
  })

  test('a listener sees the feature switches of the tenant: {config}')
    .with([
      { config: { features: { filtering: false } }, isOn: false },
      { config: { features: { filtering: true } }, isOn: true },
      { config: { region: 'eu' }, isOn: true },
      { config: null, isOn: true },
    ])
    .run(async ({ assert }, { config, isOn }) => {
      await setPluginEnabled(tenant, SENDER, true)
      await setPluginEnabled(tenant, LISTENER, true)
      await adminDb()
        .from('plugin_states')
        .where({ tenant_id: tenant.id, plugin_id: LISTENER })
        .update({ config })
      // A listener that filters unless the tenant switched that off
      decide = async (_tenantDb, isFilteringOn) => !(await isFilteringOn())

      const response = await submitForm()

      assert.equal(response.status, 201)
      assert.deepEqual(response.body.data.sent, [{ status: isOn ? 'suppressed' : 'delivered' }])
      assert.equal(await countNotifications(), isOn ? 0 : 1)
    })

  test('a listener whose query fails and that {reaction} the error does not break the sender')
    .with([
      { reaction: 'throws', status: 'delivered', created: 3 },
      { reaction: 'swallows', status: 'delivered', created: 3 },
    ])
    .run(async ({ assert }, { reaction, status, created }) => {
      await setPluginEnabled(tenant, SENDER, true)
      await setPluginEnabled(tenant, LISTENER, true)
      decide = async (tenantDb) => {
        try {
          await tenantDb.rawQuery('SELECT * FROM plugin_hook_listener_missing')
        } catch (error) {
          if (reaction === 'throws') throw error
        }
        return false
      }

      const response = await submitForm({ notifications: 3 })

      assert.equal(response.status, 201)
      assert.deepEqual(response.body.data.sent, Array(3).fill({ status }))
      assert.lengthOf(deliveriesAsked, 3)
      assert.equal(await countNotifications(), created)
    })

  test('a listener is not asked for a tenant that disabled its plugin', async ({ assert }) => {
    await setPluginEnabled(tenant, SENDER, true)
    await setPluginEnabled(tenant, LISTENER, false)
    decide = async () => false

    const response = await submitForm()

    assert.deepEqual(response.body.data.sent, [{ status: 'delivered' }])
    assert.deepEqual(deliveriesAsked, [])
    assert.equal(await countNotifications(), 1)
  })

  test('the outcome tells a failing listener from a missing one', async ({ assert }) => {
    await setPluginEnabled(tenant, SENDER, true)
    const missing = await submitForm()
    assert.deepEqual(missing.body.data.outcome, { succeeded: 0, failed: 0 })

    await setPluginEnabled(tenant, LISTENER, true)
    listenerFails = true
    const failing = await submitForm()
    assert.equal(failing.status, 201)
    assert.deepEqual(failing.body.data.outcome, { succeeded: 0, failed: 1 })
  })

  test('a public handler that throws leaves nothing behind', async ({ assert }) => {
    await setPluginEnabled(tenant, SENDER, true)

    const response = await submitForm({ fail: true })

    assert.equal(response.status, 500)
    assert.equal(await countNotifications(), 0)
  })

  test('a tenant that disabled the plugin is refused before the handler runs', async ({
    assert,
  }) => {
    await setPluginEnabled(tenant, SENDER, false)
    await setPluginEnabled(tenant, LISTENER, true)

    const response = await submitForm()

    assert.equal(response.status, 403)
    assert.equal(response.body.error, 'PluginDisabled')
    assert.deepEqual(received, [])
  })

  test('{$self} need a signed-in user on a public route')
    .with(['members', 'tokens'])
    .run(async ({ assert }, path) => {
      await setPluginEnabled(tenant, SENDER, true)

      const response = await request(BASE_URL).get(
        `/api/v1/apps/${SENDER}/public/${tenant.id}/${path}`
      )

      assert.equal(response.status, 403)
      assert.equal(response.body.error, 'E_PLUGIN_ACTOR_REQUIRED')
    })

  test('a tenantless route gets nothing of a tenant', async ({ assert }) => {
    await setPluginEnabled(tenant, SENDER, true)

    const response = await request(BASE_URL)
      .get(`/api/v1/apps/${SENDER}/public/status`)
      .set('X-Tenant-ID', String(tenant.id))

    assert.deepEqual(response.body, { data: { available: 0 } })
  })

  test('a core event only reaches the plugin for tenants that enabled it', async ({ assert }) => {
    const other = await createTenant()
    await setPluginEnabled(tenant, LISTENER, false)
    await setPluginEnabled(other.tenant, LISTENER, true)

    // The tenant that must be skipped goes first, so the other event proves it had its turn
    for (const target of [{ tenant, owner }, other]) {
      const cookies = await loginAndGetCookie(target.owner.email)
      await request(BASE_URL)
        .put(`/api/v1/tenants/${target.tenant.id}`)
        .set('Cookie', cookies)
        .set('X-Tenant-ID', String(target.tenant.id))
        .send({ name: 'Renamed' })
        .expect(200)
    }
    await waitForEvent()

    assert.deepEqual(received, [
      { hook: 'team:updated', payload: { tenantId: other.tenant.id, updatedFields: ['name'] } },
    ])
  })

  test('a tenantless listener hears of a new tenant and can check another one', async ({
    assert,
  }) => {
    const other = await createTenant()
    await setPluginEnabled(tenant, LISTENER, true)
    await setPluginEnabled(other.tenant, LISTENER, false)
    askedTenantIds = [tenant.id, other.tenant.id]

    const cookies = await loginAndGetCookie(owner.email)
    const response = await request(BASE_URL)
      .post('/api/v1/tenants')
      .set('Cookie', cookies)
      .send({ name: 'New team' })
      .expect(201)
    await waitForEvent()

    // The strict listener of the same plugin runs first, so it was skipped
    assert.deepEqual(received, [
      {
        hook: 'team:created (tenantless)',
        payload: { tenantId: response.body.data.id, ownerId: owner.id, type: 'team' },
      },
    ])
    assert.deepEqual(answers, [true, false])
  })
})
