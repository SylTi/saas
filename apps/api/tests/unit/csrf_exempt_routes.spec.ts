import { test } from '@japa/runner'
import type { HttpContext } from '@adonisjs/core/http'
import shieldConfig from '#config/shield'
import { isCsrfExemptRoute, registerCsrfExemptRoute } from '#utils/csrf_exempt_routes'

const REGISTERED_PATTERN = '/api/v1/csrf-test/:id/callback'

test.group('csrf_exempt_routes', () => {
  test('exempts webhook route {$self}')
    .with([
      '/api/v1/webhooks/stripe',
      '/api/v1/webhooks/paddle',
      '/api/v1/webhooks/lemonsqueezy',
      '/api/v1/webhooks/polar',
    ])
    .run(({ assert }, pattern) => {
      assert.isTrue(isCsrfExemptRoute(pattern))
    })

  test('does not exempt {$self}')
    .with([
      '/api/v1/auth/login',
      '/api/v1/billing/checkout',
      '/api/v1/webhooks',
      '/api/v1/webhooks/',
      '/api/v1/webhooks/unknown',
      '/api/v1/webhooks/stripe/replay',
      '/api/v1/apps/webhooks/admin/endpoints',
      '/prefix/api/v1/webhooks/stripe',
      REGISTERED_PATTERN,
    ])
    .run(({ assert }, pattern) => {
      assert.isFalse(isCsrfExemptRoute(pattern))
    })

  test('does not exempt a request without a route pattern', ({ assert }) => {
    assert.isFalse(isCsrfExemptRoute(undefined))
  })

  test('exempts a registered pattern by exact match until it is removed', ({ assert, cleanup }) => {
    const unregister = registerCsrfExemptRoute(REGISTERED_PATTERN)
    cleanup(unregister)

    assert.isTrue(isCsrfExemptRoute(REGISTERED_PATTERN))
    assert.isFalse(isCsrfExemptRoute(`${REGISTERED_PATTERN}/extra`))
    assert.isFalse(isCsrfExemptRoute('/api/v1/csrf-test/1/callback'))

    unregister()
    assert.isFalse(isCsrfExemptRoute(REGISTERED_PATTERN))
  })

  test('exempts a pattern registered for one method only for that method', ({
    assert,
    cleanup,
  }) => {
    cleanup(registerCsrfExemptRoute(REGISTERED_PATTERN, 'post'))

    assert.isTrue(isCsrfExemptRoute(REGISTERED_PATTERN, 'POST'))
    assert.isFalse(isCsrfExemptRoute(REGISTERED_PATTERN, 'DELETE'))
    assert.isFalse(isCsrfExemptRoute(REGISTERED_PATTERN))
  })

  test('shield config skips CSRF only for exempt routes', ({ assert }) => {
    const exceptRoutes = shieldConfig.csrf.exceptRoutes
    if (typeof exceptRoutes !== 'function') {
      return assert.fail('Expected exceptRoutes to be a function')
    }
    const contextFor = (pattern: string): HttpContext =>
      ({
        route: { pattern },
        request: { header: () => undefined, method: () => 'POST' },
      }) as unknown as HttpContext

    assert.isTrue(exceptRoutes(contextFor('/api/v1/webhooks/stripe')))
    assert.isFalse(exceptRoutes(contextFor('/api/v1/auth/login')))
  })
})
