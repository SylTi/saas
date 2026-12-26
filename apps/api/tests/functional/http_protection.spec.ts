import { test } from '@japa/runner'
import router from '@adonisjs/core/services/router'
import type { MiddlewareFn } from '@adonisjs/core/types/http'
import {
  apiThrottle,
  billingCodeThrottle,
  checkoutCodeThrottle,
  firstPasswordMailThrottle,
  forgotPasswordThrottle,
  loginAccountThrottle,
  loginThrottle,
  mfaChallengeThrottle,
  resendVerificationThrottle,
  resetPasswordThrottle,
  sensitiveThrottle,
} from '#start/limiter'

test.group('Security headers', () => {
  test('a matched route keeps the strict headers', async ({ client }) => {
    const response = await client.get('/')

    response.assertStatus(200)
    response.assertHeader(
      'content-security-policy',
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    )
    response.assertHeader('x-frame-options', 'DENY')
    response.assertHeader('x-content-type-options', 'nosniff')
  })
})

/**
 * Limits are lifted in the test environment, so these tests check which throttles
 * each route runs. The keys are covered by tests/unit/rate_limit_keys.spec.ts.
 */
test.group('Route throttles', () => {
  function middlewareOf(method: string, pattern: string): unknown[] {
    const route = router
      .toJSON()
      .root.find((one) => one.pattern === pattern && one.methods.includes(method))
    if (!route) {
      throw new Error(`Route not found: ${method} ${pattern}`)
    }
    return [...route.middleware.all()]
  }

  const expected: Array<[string, string, MiddlewareFn]> = [
    ['POST', '/api/v1/auth/forgot-password', forgotPasswordThrottle],
    ['POST', '/api/v1/auth/reset-password', resetPasswordThrottle],
    ['GET', '/api/v1/auth/verify-email/:token', apiThrottle],
    ['PUT', '/api/v1/auth/password', sensitiveThrottle],
    ['PUT', '/api/v1/auth/password', firstPasswordMailThrottle],
    ['POST', '/api/v1/auth/resend-verification', resendVerificationThrottle],
    ['POST', '/api/v1/auth/mfa/enable', sensitiveThrottle],
    ['POST', '/api/v1/auth/mfa/disable', sensitiveThrottle],
    ['POST', '/api/v1/auth/mfa/regenerate-backup-codes', sensitiveThrottle],
    ['GET', '/api/v1/auth/oauth/providers', apiThrottle],
    ['GET', '/api/v1/auth/oauth/:provider/redirect', apiThrottle],
    ['GET', '/api/v1/auth/oauth/:provider/callback', apiThrottle],
    ['GET', '/api/v1/invitations/:token', apiThrottle],
    ['GET', '/api/v1/billing/tiers', apiThrottle],
    ['POST', '/api/v1/billing/validate-discount-code', billingCodeThrottle],
    ['POST', '/api/v1/billing/redeem-coupon', billingCodeThrottle],
    ['POST', '/api/v1/billing/checkout', checkoutCodeThrottle],
  ]

  for (const [method, pattern, throttle] of expected) {
    test(`${method} ${pattern} runs its throttle`, ({ assert }) => {
      assert.include(middlewareOf(method, pattern), throttle)
    })
  }

  for (const [pattern, accountThrottle] of [
    ['/api/v1/auth/login', loginAccountThrottle],
    ['/api/v1/auth/mfa/challenge', mfaChallengeThrottle],
  ] as const) {
    test(`${pattern} counts the address before the account`, ({ assert }) => {
      const middleware = middlewareOf('POST', pattern)
      const addressIndex = middleware.indexOf(loginThrottle)

      assert.isAbove(addressIndex, -1)
      assert.isAbove(middleware.indexOf(accountThrottle), addressIndex)
    })
  }
})

test.group('Route ids', () => {
  for (const [method, path] of [
    ['put', '/api/v1/admin/tiers/abc'],
    ['delete', '/api/v1/admin/users/2147483648'],
    ['get', '/api/v1/tenants/99999999999'],
    ['delete', '/api/v1/tenants/1/invitations/abc'],
  ] as const) {
    test(`${method} ${path} is not found`, async ({ client }) => {
      const response = await client[method](path)

      response.assertStatus(404)
      response.assertBodyContains({ error: 'NotFound' })
    })
  }
})
