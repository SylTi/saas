import { test } from '@japa/runner'
import request from 'supertest'
import type { HttpContext } from '@adonisjs/core/http'
import { hookRegistry, pluginRegistry, type PluginManifest } from '@saas/plugins-core'
import TenantMembership from '#models/tenant_membership'
import type Tenant from '#models/tenant'
import type User from '#models/user'
import { truncateAllTables } from '../bootstrap.js'
import { mountPluginFixture, setPluginEnabled } from './helpers/plugin_fixtures.js'
import {
  BASE_URL,
  createTenant,
  createUser,
  loginAndGetCookie,
} from './helpers/plugin_purchase_fixtures.js'

const PLUGIN_ID = 'route-roles-fixture'

const manifest: PluginManifest = {
  pluginId: PLUGIN_ID,
  packageName: `@plugins/${PLUGIN_ID}`,
  version: '1.0.0',
  tier: 'B',
  requestedCapabilities: [{ capability: 'app:routes', reason: 'Test' }],
}

await mountPluginFixture(manifest, async ({ routes }) => {
  await routes.get('/settings', (ctx) => (ctx as unknown as HttpContext).response.noContent(), {
    roles: ['owner', 'admin'],
  })
})

test.group('Plugin route roles', (group) => {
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

  async function getSettings(user: User): Promise<request.Response> {
    const cookies = await loginAndGetCookie(user.email)
    return request(BASE_URL)
      .get(`/api/v1/apps/${PLUGIN_ID}/settings`)
      .set('Cookie', cookies)
      .set('X-Tenant-ID', String(tenant.id))
  }

  test('a listed role reaches the handler', async ({ assert }) => {
    const response = await getSettings(owner)

    assert.equal(response.status, 204)
  })

  test('another role gets 403 RoleRequired', async ({ assert }) => {
    const member = await createUser()
    await TenantMembership.create({ userId: member.id, tenantId: tenant.id, role: 'member' })

    const response = await getSettings(member)

    assert.equal(response.status, 403)
    assert.equal(response.body.error, 'RoleRequired')
  })
})
