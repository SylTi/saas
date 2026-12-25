import { test } from '@japa/runner'
import limiter from '@adonisjs/limiter/services/main'
import type { HttpContext } from '@adonisjs/core/http'
import sinon from 'sinon'
import { firstPasswordMailThrottle } from '#start/limiter'

/**
 * Limits are lifted in the test environment, so these tests check whether the
 * allowance is used at all. Its key is covered by rate_limit_keys.spec.ts.
 */
test.group('firstPasswordMailThrottle', (group) => {
  group.each.teardown(() => sinon.restore())

  test('{0}')
    .with([
      ['counts a request that sends a mail', null, 'user@example.com', 1],
      ['ignores a password change', 'hash', 'user@example.com', 0],
      ['ignores an account that no email reaches', null, 'github_42@oauth.local', 0],
    ] as Array<[string, string | null, string, number]>)
    .run(async ({ assert }, [, password, email, uses]) => {
      const allowance = sinon.spy(limiter, 'allowRequests')
      const next = sinon.stub().resolves()
      const ctx = {
        auth: { user: { id: 7, password, email } },
        request: { ip: () => '127.0.0.1' },
        response: { header: () => undefined },
      }

      await firstPasswordMailThrottle(ctx as unknown as HttpContext, next)

      assert.equal(allowance.callCount, uses)
      assert.isTrue(next.calledOnce)
    })
})
