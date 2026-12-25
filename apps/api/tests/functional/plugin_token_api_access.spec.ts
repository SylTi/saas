import { test } from '@japa/runner'
import request from 'supertest'
import type { HttpContext } from '@adonisjs/core/http'
import { hookRegistry, pluginRegistry, type PluginManifest } from '@saas/plugins-core'
import TenantMembership from '#models/tenant_membership'
import type Tenant from '#models/tenant'
import type User from '#models/user'
import { authTokenService } from '#services/auth_tokens/auth_token_service'
import { truncateAllTables } from '../bootstrap.js'
import { mountPluginFixture, setPluginEnabled } from './helpers/plugin_fixtures.js'
import {
  BASE_URL,
  adminDb,
  createTenant,
  loginAndGetCookie,
} from './helpers/plugin_purchase_fixtures.js'

const PLUGIN_ID = 'token-access-fixture'
const ITEMS = `/api/v1/apps/${PLUGIN_ID}/items`
const scopes = [
  { id: 'items:read', label: 'Read' },
  { id: 'items:write', label: 'Write' },
]

const manifest: PluginManifest = {
  pluginId: PLUGIN_ID,
  packageName: `@plugins/${PLUGIN_ID}`,
  version: '1.0.0',
  tier: 'B',
  requestedCapabilities: [{ capability: 'app:routes', reason: 'Test' }],
  authTokens: {
    kinds: [
      {
        id: 'sync',
        title: 'Sync',
        scopes,
        basicAuth: true,
        routes: [
          { method: 'GET', pattern: '/api/v1/notifications', scope: null },
          { method: 'GET', pattern: ITEMS, scope: 'items:read' },
          { method: 'POST', pattern: ITEMS, scope: 'items:write' },
          { method: 'GET', pattern: '/api/v1/tenants/:id', scope: null, tenantParam: 'id' },
        ],
      },
      {
        id: 'bearer-only',
        title: 'Bearer only',
        scopes,
        routes: [{ method: 'GET', pattern: '/api/v1/notifications', scope: null }],
      },
      { id: 'plain', title: 'Without routes', scopes },
    ],
  },
}

await mountPluginFixture(manifest, async ({ routes }) => {
  const describe = (ctx: unknown) => {
    const { authToken, tenant, auth, response } = ctx as HttpContext
    response.ok({ authToken, tenantId: tenant?.id, userId: auth.user?.id })
  }
  await routes.get('/items', describe)
  await routes.post('/items', describe)
})

test.group('Plugin token API access', (group) => {
  let tenant: Tenant
  let owner: User

  group.each.setup(async () => {
    await truncateAllTables()
    ;({ tenant, owner } = await createTenant())
    await setPluginEnabled(tenant, PLUGIN_ID, true)
  })

  group.teardown(() => {
    hookRegistry.removeAllPluginHooks(PLUGIN_ID)
    pluginRegistry.unregister(PLUGIN_ID)
  })

  async function issue(kind = 'sync', tokenScopes = ['items:read']) {
    return authTokenService.createToken({
      tenantId: tenant.id,
      userId: owner.id,
      actorUserId: owner.id,
      pluginId: PLUGIN_ID,
      kind,
      name: 'Client',
      scopes: tokenScopes,
    })
  }

  function get(path: string, authorization: string): request.Test {
    return request(BASE_URL).get(path).set('Authorization', authorization)
  }

  test('a token calls a listed core route', async () => {
    const { tokenValue } = await issue()

    await get('/api/v1/notifications', `Bearer ${tokenValue}`).expect(200)
  })

  test('a plugin route sees the token, and its tenant wins over X-Tenant-ID', async ({
    assert,
  }) => {
    const { token, tokenValue } = await issue()
    const other = await createTenant()
    await TenantMembership.create({ userId: owner.id, tenantId: other.tenant.id, role: 'owner' })
    await setPluginEnabled(other.tenant, PLUGIN_ID, true)

    const response = await get(ITEMS, `Bearer ${tokenValue}`)
      .set('X-Tenant-ID', String(other.tenant.id))
      .expect(200)

    assert.deepEqual(response.body, {
      authToken: {
        id: token.id,
        pluginId: PLUGIN_ID,
        kind: 'sync',
        tenantId: tenant.id,
        userId: owner.id,
        scopes: ['items:read'],
      },
      tenantId: tenant.id,
      userId: owner.id,
    })
  })

  test('an unlisted route and a missing scope are refused with 403', async ({ assert }) => {
    const { tokenValue } = await issue()

    const unlisted = await get('/api/v1/notifications/unread-count', `Bearer ${tokenValue}`)
    assert.equal(unlisted.status, 403)
    assert.equal(unlisted.body.error, 'TokenRouteDenied')

    const missingScope = await request(BASE_URL)
      .post(ITEMS)
      .set('Authorization', `Bearer ${tokenValue}`)
    assert.equal(missingScope.status, 403)
    assert.equal(missingScope.body.error, 'TokenScopeMissing')
  })

  test('a route naming another tenant is refused with 403', async ({ assert }) => {
    const { tokenValue } = await issue()
    const other = await createTenant()
    await TenantMembership.create({ userId: owner.id, tenantId: other.tenant.id, role: 'owner' })

    await get(`/api/v1/tenants/${tenant.id}`, `Bearer ${tokenValue}`).expect(200)
    const response = await get(`/api/v1/tenants/${other.tenant.id}`, `Bearer ${tokenValue}`)
    assert.equal(response.status, 403)
    assert.equal(response.body.error, 'TokenTenantMismatch')
  })

  test('a revoked token, a removed member and an invalid token get 401', async ({ assert }) => {
    const revoked = await issue()
    await authTokenService.revokeToken({
      tenantId: tenant.id,
      pluginId: PLUGIN_ID,
      tokenId: revoked.token.id,
      actorUserId: owner.id,
    })
    const response = await get('/api/v1/notifications', `Bearer ${revoked.tokenValue}`)
    assert.equal(response.status, 401)
    assert.equal(response.body.error, 'Unauthorized')

    const { tokenValue } = await issue()
    await adminDb()
      .from('tenant_memberships')
      .where({ tenant_id: tenant.id, user_id: owner.id })
      .delete()
    await get('/api/v1/notifications', `Bearer ${tokenValue}`).expect(401)

    await get('/api/v1/notifications', `Bearer ${tenant.id}.${'0'.repeat(64)}`).expect(401)
  })

  test('only kinds with routes and basicAuth accept their credentials', async () => {
    const sync = await issue()
    const basic = (value: string) => `Basic ${Buffer.from(`client:${value}`).toString('base64')}`
    await get('/api/v1/notifications', basic(sync.tokenValue)).expect(200)

    const bearerOnly = await issue('bearer-only')
    await get('/api/v1/notifications', `Bearer ${bearerOnly.tokenValue}`).expect(200)
    await get('/api/v1/notifications', basic(bearerOnly.tokenValue)).expect(401)

    const plain = await issue('plain')
    await get('/api/v1/notifications', `Bearer ${plain.tokenValue}`).expect(401)
  })

  test('a token request never falls back to the session', async () => {
    const cookies = await loginAndGetCookie(owner.email)

    await request(BASE_URL)
      .get('/api/v1/notifications')
      .set('Cookie', cookies)
      .set('X-Tenant-ID', String(tenant.id))
      .expect(200)
    await request(BASE_URL)
      .get('/api/v1/notifications')
      .set('Cookie', cookies)
      .set('X-Tenant-ID', String(tenant.id))
      .set('Authorization', 'Bearer invalid')
      .expect(401)
  })

  test('a token stops working on every route once its plugin is disabled', async ({ assert }) => {
    const { tokenValue } = await issue()
    await adminDb()
      .from('plugin_states')
      .where({ tenant_id: tenant.id, plugin_id: PLUGIN_ID })
      .update({ enabled: false })

    for (const path of [ITEMS, '/api/v1/notifications']) {
      const response = await get(path, `Bearer ${tokenValue}`)
      assert.equal(response.status, 403, path)
      assert.equal(response.body.error, 'PluginDisabled', path)
    }
  })
})
