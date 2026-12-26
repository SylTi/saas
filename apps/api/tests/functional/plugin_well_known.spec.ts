import { test } from '@japa/runner'
import request from 'supertest'
import type { HttpContext } from '@adonisjs/core/http'
import { hookRegistry, pluginRegistry, type PluginManifest } from '@saas/plugins-core'
import type Tenant from '#models/tenant'
import type User from '#models/user'
import { truncateAllTables } from '../bootstrap.js'
import { mountPluginFixture, setPluginEnabled } from './helpers/plugin_fixtures.js'
import { BASE_URL, createTenant, loginAndGetCookie } from './helpers/plugin_purchase_fixtures.js'

const PLUGIN_ID = 'well-known-demo'
const CHALLENGE = 'Bearer resource_metadata="https://app.test/.well-known/demo-doc/protected"'

function manifest(pluginId: string, wellKnown: string[]): PluginManifest {
  return {
    pluginId,
    packageName: `@plugins/${pluginId}`,
    version: '1.0.0',
    tier: 'C',
    requestedCapabilities: [{ capability: 'app:routes', reason: 'Test' }],
    wellKnown,
  }
}

function respond(ctx: unknown): HttpContext['response'] {
  return (ctx as HttpContext).response
}

await mountPluginFixture(manifest(PLUGIN_ID, ['demo-doc']), async ({ routes }) => {
  await routes.wellKnown('demo-doc', (ctx) => {
    respond(ctx).ok({ below: (ctx as HttpContext).params['*'] ?? [], plugin: ctx.plugin?.id })
  })
  await routes.get('/protected', (ctx) => respond(ctx).ok({ userId: ctx.auth?.user?.id }), {
    challenge: CHALLENGE,
  })
  await routes.get('/refuses', (ctx) => respond(ctx).unauthorized({ error: 'Unauthorized' }), {
    challenge: CHALLENGE,
  })
  await routes.get('/computed', (ctx) => respond(ctx).ok({ userId: ctx.auth?.user?.id }), {
    challenge: () => computedChallenge,
  })
})

let computedChallenge: string | null = null

async function mountFailure(pluginId: string, wellKnown: string[], name: string): Promise<string> {
  try {
    await mountPluginFixture(manifest(pluginId, wellKnown), async ({ routes }) => {
      await routes.wellKnown(name, (ctx) => respond(ctx).ok({}))
    })
    return 'mounted'
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

const undeclared = await mountFailure('well-known-undeclared', [], 'demo-doc')
const taken = await mountFailure('well-known-taken', ['demo-doc'], 'demo-doc')

test.group('Plugin well-known documents and challenges', (group) => {
  let tenant: Tenant
  let owner: User

  group.each.setup(async () => {
    await truncateAllTables()
    ;({ tenant, owner } = await createTenant())
    await setPluginEnabled(tenant, PLUGIN_ID, true)
  })

  group.teardown(() => {
    for (const pluginId of [PLUGIN_ID, 'well-known-undeclared', 'well-known-taken']) {
      hookRegistry.removeAllPluginHooks(pluginId)
      pluginRegistry.unregister(pluginId)
    }
  })

  test('a declared document answers at the site root and below, without a session', async ({
    assert,
  }) => {
    const root = await request(BASE_URL).get('/.well-known/demo-doc').expect(200)
    assert.deepEqual(root.body, { below: [], plugin: PLUGIN_ID })

    const below = await request(BASE_URL)
      .get('/.well-known/demo-doc/api/v1/apps/demo/mcp')
      .expect(200)
    assert.deepEqual(below.body.below, ['api', 'v1', 'apps', 'demo', 'mcp'])
  })

  test('a plugin cannot serve an undeclared name, nor one another plugin serves', ({ assert }) => {
    assert.include(undeclared, 'without declaring it in wellKnown')
    assert.include(taken, 'already served by plugin "well-known-demo"')
  })

  test('the 401 answers of a route with a challenge carry WWW-Authenticate', async ({ assert }) => {
    const anonymous = await request(BASE_URL).get(`/api/v1/apps/${PLUGIN_ID}/protected`)
    assert.equal(anonymous.status, 401)
    assert.equal(anonymous.headers['www-authenticate'], CHALLENGE)

    const badToken = await request(BASE_URL)
      .get(`/api/v1/apps/${PLUGIN_ID}/protected`)
      .set('Authorization', 'Bearer invalid')
    assert.equal(badToken.status, 401)
    assert.equal(badToken.headers['www-authenticate'], CHALLENGE)

    const cookies = await loginAndGetCookie(owner.email)
    const signedIn = await request(BASE_URL)
      .get(`/api/v1/apps/${PLUGIN_ID}/protected`)
      .set('Cookie', cookies)
      .set('X-Tenant-ID', String(tenant.id))
      .expect(200)
    assert.isUndefined(signedIn.headers['www-authenticate'])

    const refused = await request(BASE_URL)
      .get(`/api/v1/apps/${PLUGIN_ID}/refuses`)
      .set('Cookie', cookies)
      .set('X-Tenant-ID', String(tenant.id))
    assert.equal(refused.status, 401)
    assert.equal(refused.headers['www-authenticate'], CHALLENGE)
  })

  test('a challenge function is read at each 401 answer', async ({ assert }) => {
    const path = `/api/v1/apps/${PLUGIN_ID}/computed`

    computedChallenge = null
    const without = await request(BASE_URL).get(path)
    assert.equal(without.status, 401)
    assert.isUndefined(without.headers['www-authenticate'])

    computedChallenge = 'Bearer realm="later"'
    const later = await request(BASE_URL).get(path)
    assert.equal(later.headers['www-authenticate'], 'Bearer realm="later"')

    computedChallenge = 'Bearer\r\nX-Injected: 1'
    const invalid = await request(BASE_URL).get(path)
    assert.isUndefined(invalid.headers['www-authenticate'])
  })
})
