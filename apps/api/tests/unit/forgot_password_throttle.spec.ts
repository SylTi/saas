import { test } from '@japa/runner'
import type { HttpContext } from '@adonisjs/core/http'
import sinon from 'sinon'
import env from '#start/env'

/**
 * Limits are lifted in the test environment, so the module is loaded a second time as in
 * production. That the route runs this throttle is checked by http_protection.spec.ts.
 */
async function loadEnforcedLimits(): Promise<typeof import('#start/limiter')> {
  const get = env.get.bind(env)
  const stub: sinon.SinonStub = sinon.stub(env, 'get')
  stub.callsFake((key: never) => (key === 'NODE_ENV' ? 'production' : get(key)))
  try {
    return await import(new URL('../../start/limiter.js?enforced', import.meta.url).href)
  } finally {
    stub.restore()
  }
}

test.group('forgotPasswordThrottle', () => {
  test('lets an address ask for three mails per hour', async ({ assert }) => {
    const { forgotPasswordThrottle } = await loadEnforcedLimits()
    const next = sinon.stub().resolves()
    const send = async (ip: string): Promise<void> => {
      const ctx = { auth: {}, request: { ip: () => ip }, response: { header: () => undefined } }
      await forgotPasswordThrottle(ctx as unknown as HttpContext, next)
    }

    for (let count = 0; count < 3; count++) {
      await send('203.0.113.7')
    }
    const refusal: unknown = await send('203.0.113.7').catch((error: unknown) => error)

    assert.equal(next.callCount, 3)
    assert.propertyVal(refusal, 'status', 429)
    const { availableIn } = (refusal as { response: { availableIn: number } }).response
    assert.isAbove(availableIn, 3500)
    assert.isAtMost(availableIn, 3600)

    await send('203.0.113.8')
    assert.equal(next.callCount, 4)
  })
})
