import { test } from '@japa/runner'
import request from 'supertest'
import db from '@adonisjs/lucid/services/db'
import {
  pluginRegistry,
  type PluginHttpContext,
  type PluginManifest,
  type UserDTO,
} from '@saas/plugins-core'
import { AUDIT_EVENT_TYPES, type AuditEvent, type AuditEventType } from '@saas/shared'
import PluginState from '#models/plugin_state'
import type Tenant from '#models/tenant'
import TenantMembership from '#models/tenant_membership'
import User from '#models/user'
import { auditEventBus } from '#services/audit_event_bus'
import { createCoreFacadeFactory } from '#services/plugins/core_facade_factory'
import { setRlsContext, setSystemRlsContext } from '#utils/rls_context'
import { truncateAllTables } from '../bootstrap.js'
import {
  BASE_URL,
  createTenant,
  loginAndGetCookie,
  uniqueId,
} from './helpers/plugin_purchase_fixtures.js'

const PLUGIN_ID = 'management-test'
const MANIFEST: PluginManifest = {
  pluginId: PLUGIN_ID,
  packageName: '@plugins/management-test',
  version: '1.0.0',
  tier: 'B',
  requestedCapabilities: [],
}

test.group('Plugin management routes', (group) => {
  let events: AuditEvent[]
  let subscriptionId: symbol
  let tenant: Tenant
  let cookies: string[]

  group.each.setup(async () => {
    await truncateAllTables()
    pluginRegistry.unregister(PLUGIN_ID)
    pluginRegistry.register(MANIFEST)
    pluginRegistry.setStatus(PLUGIN_ID, 'active')

    const created = await createTenant()
    tenant = created.tenant
    cookies = await loginAndGetCookie(created.owner.email)
    events = []
    subscriptionId = auditEventBus.subscribe((event) => {
      events.push(event)
    })
  })

  group.each.teardown(() => {
    auditEventBus.unsubscribe(subscriptionId)
    pluginRegistry.unregister(PLUGIN_ID)
  })

  function send(method: 'post' | 'put', action: string, body?: object): request.Test {
    return request(BASE_URL)
      [method](`/api/v1/plugins/${PLUGIN_ID}/${action}`)
      .set('Cookie', cookies)
      .set('X-Tenant-ID', String(tenant.id))
      .send(body)
  }

  async function findEvent(type: AuditEventType): Promise<AuditEvent | undefined> {
    // Events are published asynchronously
    await new Promise((resolve) => setTimeout(resolve, 100))
    return events.find((event) => event.type === type)
  }

  async function storedConfig(): Promise<unknown> {
    const state = await PluginState.query({ client: db.connection('postgres_admin') })
      .where('tenant_id', tenant.id)
      .where('plugin_id', PLUGIN_ID)
      .firstOrFail()
    return state.config
  }

  test('enable and disable are audited for the tenant', async ({ assert }) => {
    await send('post', 'enable').expect(200)
    const enabled = await findEvent(AUDIT_EVENT_TYPES.PLUGIN_ENABLE)
    assert.equal(enabled?.tenantId, tenant.id)
    assert.equal(enabled?.resource?.id, PLUGIN_ID)

    await send('post', 'disable').expect(200)
    const disabled = await findEvent(AUDIT_EVENT_TYPES.PLUGIN_DISABLE)
    assert.equal(disabled?.tenantId, tenant.id)
    assert.equal(disabled?.resource?.id, PLUGIN_ID)
  })

  test('disabling a plugin that was never installed is not audited', async ({ assert }) => {
    await send('post', 'disable').expect(200)

    assert.isUndefined(await findEvent(AUDIT_EVENT_TYPES.PLUGIN_DISABLE))
  })

  test('sending back a redacted config keeps the secret and audits only key names', async ({
    assert,
  }) => {
    await send('post', 'enable').expect(200)
    await send('put', 'config', { apiKey: 'stored-key', region: 'eu' }).expect(200)
    await findEvent(AUDIT_EVENT_TYPES.PLUGIN_CONFIG_UPDATE)
    events.length = 0

    const response = await send('put', 'config', { apiKey: '[REDACTED]', region: 'us' }).expect(200)

    assert.deepEqual(response.body.data.config, { apiKey: '[REDACTED]', region: 'us' })
    assert.deepEqual(await storedConfig(), { apiKey: 'stored-key', region: 'us' })
    const updated = await findEvent(AUDIT_EVENT_TYPES.PLUGIN_CONFIG_UPDATE)
    assert.equal(updated?.tenantId, tenant.id)
    assert.deepEqual(updated?.meta, { changedKeys: ['region'] })
  })

  test('a placeholder without a stored secret is rejected', async ({ assert }) => {
    await send('post', 'enable').expect(200)

    const response = await send('put', 'config', { apiKey: '[REDACTED]' }).expect(422)

    assert.equal(response.body.error, 'ValidationError')
    assert.isNull(await storedConfig())
  })
})

test.group('plugin_states RLS', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  test('the system identity can list states but not change them', async ({ assert }) => {
    const { tenant } = await createTenant()
    await db.connection('postgres_admin').table('plugin_states').insert({
      tenant_id: tenant.id,
      plugin_id: PLUGIN_ID,
      version: '1.0.0',
      enabled: true,
    })

    await db.transaction(async (trx) => {
      await trx.rawQuery('SET LOCAL ROLE app_user')

      await setSystemRlsContext(trx)
      assert.lengthOf(await trx.from('plugin_states').select('id'), 1)
      await trx.from('plugin_states').update({ enabled: false })

      await setRlsContext(trx, tenant.id + 1)
      assert.lengthOf(await trx.from('plugin_states').select('id'), 0)

      await setRlsContext(trx, tenant.id)
      const states = await trx.from('plugin_states').select('enabled')
      assert.deepEqual(
        states.map(({ enabled }) => enabled),
        [true]
      )
    })
  })
})

test.group('Core users facade search', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  async function search(tenantId: number, term: string): Promise<UserDTO[]> {
    return db.transaction(async (trx) => {
      await setRlsContext(trx, tenantId)
      const capability = 'core:service:users:read'
      const ctx: PluginHttpContext = {
        tenant: { id: tenantId },
        tenantDb: trx,
        plugin: { id: PLUGIN_ID, grantedCapabilities: [capability] },
      }
      const facades = createCoreFacadeFactory({
        pluginId: PLUGIN_ID,
        manifest: MANIFEST,
        deploymentGrantedCapabilities: new Set([capability]),
      }).forRequest(ctx)
      return facades.users!.search(term)
    })
  }

  test('finds a match beyond the first page of members and escapes wildcards', async ({
    assert,
  }) => {
    const { tenant } = await createTenant()
    for (let index = 0; index < 25; index++) {
      const user = await User.create({
        email: `member-${index}-${uniqueId()}@example.com`,
        password: 'password123',
        fullName: index === 24 ? 'Alice Last' : `Member ${index}`,
        role: 'user',
        emailVerified: true,
        mfaEnabled: false,
      })
      await TenantMembership.create({ userId: user.id, tenantId: tenant.id, role: 'member' })
    }

    const matches = await search(tenant.id, 'alice')

    assert.deepEqual(
      matches.map(({ fullName }) => fullName),
      ['Alice Last']
    )
    assert.lengthOf(await search(tenant.id, '%%'), 0)
  })
})
