import { test } from '@japa/runner'
import type { HttpContext } from '@adonisjs/core/http'
import type { PluginAuthTokenRoute } from '@saas/plugins-core'
import shieldConfig from '#config/shield'
import {
  authorizeTokenRoute,
  readTokenAuthorization,
} from '#services/auth_tokens/token_route_access'

const token = {
  id: 'token-id',
  pluginId: 'demo',
  kind: 'sync',
  tenantId: 7,
  userId: 3,
  scopes: ['items:read'],
}

const routes: PluginAuthTokenRoute[] = [
  { method: 'GET', pattern: '/api/v1/notifications', scope: null },
  { method: 'POST', pattern: '/api/v1/apps/demo/items', scope: 'items:write' },
  { method: 'GET', pattern: '/api/v1/tenants/:id', scope: 'items:read', tenantParam: 'id' },
]

test.group('authorizeTokenRoute', () => {
  test('allows a listed route', ({ assert }) => {
    assert.isNull(authorizeTokenRoute(token, routes, 'get', '/api/v1/notifications', {}))
    assert.isNull(authorizeTokenRoute(token, routes, 'GET', '/api/v1/tenants/:id', { id: '7' }))
  })

  test('refuses an unlisted route, a missing scope and another tenant', ({ assert }) => {
    assert.equal(
      authorizeTokenRoute(token, routes, 'POST', '/api/v1/notifications', {})?.error,
      'TokenRouteDenied'
    )
    assert.equal(
      authorizeTokenRoute(token, routes, 'GET', undefined, {})?.error,
      'TokenRouteDenied'
    )
    assert.equal(
      authorizeTokenRoute(token, routes, 'POST', '/api/v1/apps/demo/items', {})?.error,
      'TokenScopeMissing'
    )
    assert.equal(
      authorizeTokenRoute(token, routes, 'GET', '/api/v1/tenants/:id', { id: '8' })?.error,
      'TokenTenantMismatch'
    )
  })
})

test.group('readTokenAuthorization', () => {
  test('reads Bearer and Basic credentials', ({ assert }) => {
    assert.deepEqual(readTokenAuthorization('Bearer 7.abc'), { scheme: 'bearer', token: '7.abc' })
    const basic = Buffer.from('anyone:7.abc:def').toString('base64')
    assert.deepEqual(readTokenAuthorization(`basic ${basic}`), {
      scheme: 'basic',
      token: '7.abc:def',
    })
  })

  test('refuses other schemes and Basic without a password', ({ assert }) => {
    assert.isNull(readTokenAuthorization(undefined))
    assert.isNull(readTokenAuthorization('Digest abc'))
    assert.isNull(readTokenAuthorization(`Basic ${Buffer.from('nopassword').toString('base64')}`))
  })
})

test.group('CSRF of token requests', () => {
  function exempt(authorization?: string): boolean {
    const ctx = {
      route: { pattern: '/api/v1/notifications/read-all' },
      request: {
        method: () => 'POST',
        header: (name: string) => (name === 'authorization' ? authorization : undefined),
      },
    } as unknown as HttpContext
    const exceptRoutes = shieldConfig.csrf.exceptRoutes as (ctx: HttpContext) => boolean
    return exceptRoutes(ctx)
  }

  test('exempts Bearer and Basic requests only', ({ assert }) => {
    assert.isTrue(exempt('Bearer 7.abc'))
    assert.isTrue(exempt('Basic YTpi'))
    assert.isFalse(exempt())
    assert.isFalse(exempt('Digest abc'))
  })
})
