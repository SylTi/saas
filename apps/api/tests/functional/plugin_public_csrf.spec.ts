import { test } from '@japa/runner'
import type { HttpContext } from '@adonisjs/core/http'
import encryption from '@adonisjs/core/services/encryption'
import router from '@adonisjs/core/services/router'
import { csrfFactory } from '@adonisjs/shield/guards'
import { hookRegistry, pluginRegistry } from '@saas/plugins-core'
import shieldConfig from '#config/shield'
import { mountPluginFixture } from './helpers/plugin_fixtures.js'

const PLUGIN_ID = 'csrf-demo'
const PREFIX = `/api/v1/apps/${PLUGIN_ID}`

await mountPluginFixture(
  {
    pluginId: PLUGIN_ID,
    packageName: `@plugins/${PLUGIN_ID}`,
    version: '1.0.0',
    tier: 'C',
    requestedCapabilities: [{ capability: 'app:routes', reason: 'Test' }],
  },
  async ({ routes }) => {
    const ok = (ctx: unknown) => (ctx as HttpContext).response.noContent()
    await routes.post('/public/register', ok, { public: true, tenantless: true })
    await routes.post('/public/token', ok, { public: true, tenantless: true })
    await routes.post('/approve', ok)
    await routes.delete('/grants/:id', ok)
  }
)

/**
 * Runs the CSRF guard of the shield config, enabled as outside tests, on the routes the
 * plugins registered. CSRF is off when NODE_ENV is test, so HTTP tests cannot show it.
 */
// Shield is built against its own copy of the @adonisjs/core types
const csrfGuard = csrfFactory(
  { ...shieldConfig.csrf, enabled: true },
  encryption as unknown as Parameters<typeof csrfFactory>[1]
)

/** A request without a CSRF token, as a server or a cross-site form sends it */
async function checkWithoutToken(method: string, url: string): Promise<void> {
  const match = router.match(url, method, false)
  if (!match) throw new Error(`No route matches ${method} ${url}`)
  const session = new Map<string, unknown>()
  const ctx = {
    route: match.route,
    request: { method: () => method, input: () => undefined, header: () => undefined },
    response: { encryptedCookie: () => {} },
    session: {
      get: (key: string) => session.get(key),
      put: (key: string, value: unknown) => session.set(key, value),
    },
  }
  await csrfGuard(ctx as unknown as HttpContext)
}

test.group('CSRF on plugin routes', (group) => {
  group.teardown(() => {
    hookRegistry.removeAllPluginHooks(PLUGIN_ID)
    pluginRegistry.unregister(PLUGIN_ID)
  })

  test('a public plugin route answers without a CSRF token: {$self}')
    .with([`${PREFIX}/public/register`, `${PREFIX}/public/token`])
    .run(async (_ctx, url) => {
      await checkWithoutToken('POST', url)
    })

  test('a private plugin route still requires a CSRF token', async ({ assert }) => {
    await assert.rejects(() => checkWithoutToken('POST', `${PREFIX}/approve`), /CSRF/)
    await assert.rejects(() => checkWithoutToken('DELETE', `${PREFIX}/grants/1`), /CSRF/)
  })
})
