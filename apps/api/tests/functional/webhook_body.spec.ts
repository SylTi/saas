import { test } from '@japa/runner'
import request from 'supertest'
import router from '@adonisjs/core/services/router'
import type { HttpContext } from '@adonisjs/core/http'
import shield from '#config/shield'
import { BASE_URL, postStripeWebhook, uniqueId } from './helpers/plugin_purchase_fixtures.js'

test.group('Payment webhook bodies', () => {
  const providers = ['stripe', 'paddle', 'lemonsqueezy', 'polar']
  function customerEvent() {
    return JSON.stringify({
      id: `evt_${uniqueId()}`,
      type: 'customer.created',
      data: { object: {} },
    })
  }

  test('exempts from browser CSRF only the payment paths, the public and the token-only plugin routes', ({
    assert,
  }) => {
    const exceptRoutes = shield.csrf.exceptRoutes
    if (typeof exceptRoutes !== 'function') {
      return assert.fail('Expected exceptRoutes to be a function')
    }

    const exemptPaths = Object.values(router.toJSON())
      .flat()
      .flatMap(({ pattern, methods }) =>
        methods
          .filter((method) => shield.csrf.methods?.includes(method))
          .map((method) => ({
            pattern,
            method,
          }))
      )
      .filter(({ pattern, method }) =>
        exceptRoutes({
          route: { pattern },
          request: { method: () => method, header: () => undefined },
        } as unknown as HttpContext)
      )
      .map(({ pattern }) => pattern)

    const payments = providers.map((name) => '/api/v1/webhooks/' + name)
    const publicPluginRoute = /^\/api\/v1\/apps\/[^/]+\/public\//
    // Token-only routes refuse every request without a token, so no session reaches them
    const tokenOnly = ['/api/v1/apps/mcp/mcp']
    assert.includeMembers(exemptPaths, payments)
    assert.includeMembers(exemptPaths, ['/api/v1/apps/mcp/public/oauth/token', ...tokenOnly])
    assert.deepEqual(
      exemptPaths.filter(
        (pattern) =>
          !payments.includes(pattern) &&
          !publicPluginRoute.test(pattern) &&
          !tokenOnly.includes(pattern)
      ),
      []
    )
  })

  test('verifies a signed delivery without a Content-Type', async ({ assert }) => {
    const response = await postStripeWebhook(customerEvent()).unset('Content-Type')
    assert.equal(response.status, 200)
    assert.isTrue(response.body.data.processed)
  })

  test('rejects a byte order mark added after signing', async ({ assert }) => {
    const payload = customerEvent()
    const response = await postStripeWebhook('\uFEFF' + payload, payload)
    assert.equal(response.status, 400)
    assert.equal(response.body.error, 'WebhookError')
  })

  test('verifies the exact UTF-8 text including spacing and empty values', async ({ assert }) => {
    const event = {
      id: `evt_${uniqueId()}`,
      object: 'event',
      type: 'customer.created',
      data: { object: { name: 'Élodie', description: '' } },
    }
    const payload = JSON.stringify(event, null, 2) + '\n'
    const changed = await postStripeWebhook(JSON.stringify(event), payload)
    assert.equal(changed.status, 400)
    assert.equal(changed.body.error, 'WebhookError')

    const signed = await postStripeWebhook(payload)
    assert.equal(signed.status, 200)
    assert.isTrue(signed.body.data.processed)
    assert.equal(signed.body.data.eventType, event.type)
  })

  for (const provider of providers) {
    test(`passes JSON to the ${provider} signature check`, async ({ assert }) => {
      const response = await request(BASE_URL)
        .post('/api/v1/webhooks/' + provider)
        .send({ id: 'unsigned' })
        .expect(400)
      assert.equal(response.body.error, 'InvalidSignature')
    })
  }

  test('distinguishes an empty body from a missing signature', async ({ assert }) => {
    const response = await request(BASE_URL)
      .post('/api/v1/webhooks/stripe')
      .type('json')
      .send('')
      .expect(400)
    assert.equal(response.body.error, 'InvalidPayload')
  })

  test('limits raw payment requests to one MiB measured in bytes', async ({ assert }) => {
    const limit = 1024 * 1024
    const base = JSON.stringify({ text: '' })
    const body = JSON.stringify({ text: 'a'.repeat(limit - base.length) })
    const endpoint = '/api/v1/webhooks/stripe'
    const allowed = await request(BASE_URL).post(endpoint).type('json').send(body).expect(400)
    assert.equal(allowed.body.error, 'InvalidSignature')

    const larger = body.replace('a', 'é')
    for (const type of ['application/json', 'application/octet-stream']) {
      const refused = await request(BASE_URL).post(endpoint).type(type).send(larger).expect(413)
      assert.equal(refused.body.error, 'PayloadTooLarge')
    }
    const untyped = await request(BASE_URL)
      .post(endpoint)
      .send(larger)
      .unset('Content-Type')
      .expect(413)
    assert.equal(untyped.body.error, 'PayloadTooLarge')
  })
})
