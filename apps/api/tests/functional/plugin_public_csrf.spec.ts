import { test } from '@japa/runner'
import type { HttpContext } from '@adonisjs/core/http'
import encryption from '@adonisjs/core/services/encryption'
import router from '@adonisjs/core/services/router'
import { csrfFactory } from '@adonisjs/shield/guards'
import shieldConfig from '#config/shield'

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

test.group('CSRF on plugin routes', () => {
  test('a public plugin route answers without a CSRF token: {$self}')
    .with([
      '/api/v1/apps/mcp/public/oauth/register',
      '/api/v1/apps/mcp/public/oauth/token',
      '/api/v1/apps/mcp/public/oauth/revoke',
    ])
    .run(async (_ctx, url) => {
      await checkWithoutToken('POST', url)
    })

  test('a private plugin route still requires a CSRF token', async ({ assert }) => {
    await assert.rejects(() => checkWithoutToken('POST', '/api/v1/apps/mcp/oauth/approve'), /CSRF/)
    await assert.rejects(() => checkWithoutToken('DELETE', '/api/v1/apps/mcp/grants/1'), /CSRF/)
  })
})
