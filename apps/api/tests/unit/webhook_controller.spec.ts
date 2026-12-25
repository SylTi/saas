import { test } from '@japa/runner'
import sinon from 'sinon'
import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import WebhookController from '#controllers/webhook_controller'
import PaymentService from '#services/payment_service'
import { useProviderEnv } from '../functional/helpers/subscription_webhook_fixtures.js'

/** What the request of each provider looks like; providers retry on every status outside 2xx */
const PROVIDERS: Array<{
  provider: string
  action: 'handleStripe' | 'handlePaddle' | 'handleLemonSqueezy' | 'handlePolar'
  label: string
  headers: Record<string, string>
  /** What the provider class receives */
  signature: string
  /** What the log entry of a failure contains besides the error */
  logged: Record<string, unknown>
}> = [
  {
    provider: 'stripe',
    action: 'handleStripe',
    label: 'Stripe',
    headers: { 'stripe-signature': 't=1700000000,v1=0123456789abcdef' },
    signature: 't=1700000000,v1=0123456789abcdef',
    logged: { signature: 't=1700000000,v1=0123...' },
  },
  {
    provider: 'paddle',
    action: 'handlePaddle',
    label: 'Paddle',
    headers: { 'paddle-signature': 'ts=1700000000;h1=abcd' },
    signature: 'ts=1700000000;h1=abcd',
    logged: {},
  },
  {
    provider: 'lemonsqueezy',
    action: 'handleLemonSqueezy',
    label: 'LemonSqueezy',
    headers: { 'x-signature': 'abcd' },
    signature: 'abcd',
    logged: {},
  },
  {
    provider: 'polar',
    action: 'handlePolar',
    label: 'Polar',
    headers: {
      'webhook-id': 'msg_1',
      'webhook-timestamp': '1700000000',
      'webhook-signature': 'v1,abcd',
    },
    signature: 'msg_1|1700000000|v1,abcd',
    logged: {},
  },
]

/** Run one webhook action and return the responses it sent */
async function send(
  action: (typeof PROVIDERS)[number]['action'],
  body: string | null,
  headers: Record<string, string>
): Promise<Array<{ status: number; body: unknown }>> {
  const sent: Array<{ status: number; body: unknown }> = []
  const ctx = {
    request: { raw: () => body, header: (name: string) => headers[name] },
    response: {
      json: (value: unknown) => sent.push({ status: 200, body: value }),
      badRequest: (value: unknown) => sent.push({ status: 400, body: value }),
    },
  } as unknown as HttpContext
  await new WebhookController()[action](ctx)
  return sent
}

const FAILURE = {
  status: 400,
  body: { error: 'WebhookError', message: 'Webhook processing failed' },
}

test.group('Webhook controller', (group) => {
  let restoreEnv: () => void = () => {}

  group.each.setup(() => {
    restoreEnv = useProviderEnv()
  })
  group.each.teardown(() => {
    sinon.restore()
    restoreEnv()
  })

  test('{provider}: a request without body is refused')
    .with(PROVIDERS)
    .run(async ({ assert }, { action, headers }) => {
      const process = sinon.stub(PaymentService.prototype, 'processWebhook')

      assert.deepEqual(await send(action, null, headers), [
        { status: 400, body: { error: 'InvalidPayload', message: 'Missing request body' } },
      ])
      assert.isTrue(process.notCalled)
    })

  test('{provider}: a request without signature is refused')
    .with(PROVIDERS)
    .run(async ({ assert }, { action, label }) => {
      const process = sinon.stub(PaymentService.prototype, 'processWebhook')

      assert.deepEqual(await send(action, '{}', {}), [
        {
          status: 400,
          body: { error: 'InvalidSignature', message: `Missing ${label} signature header` },
        },
      ])
      assert.isTrue(process.notCalled)
    })

  test('{provider}: the raw body and signature reach the provider')
    .with(PROVIDERS)
    .run(async ({ assert }, { provider, action, headers, signature }) => {
      const process = sinon
        .stub(PaymentService.prototype, 'processWebhook')
        .resolves({ processed: true, eventType: 'an.event' })

      assert.deepEqual(await send(action, '{"raw": 1}', headers), [
        {
          status: 200,
          body: {
            data: { received: true, processed: true, eventType: 'an.event' },
            message: undefined,
          },
        },
      ])
      assert.deepEqual(process.args, [['{"raw": 1}', signature]])
      assert.equal(process.firstCall.thisValue.providerName, provider)
    })

  test('{provider}: a repeated event is acknowledged')
    .with(PROVIDERS)
    .run(async ({ assert }, { action, headers }) => {
      const repeated = {
        processed: false,
        eventType: 'an.event',
        message: 'Event already processed',
      }
      sinon.stub(PaymentService.prototype, 'processWebhook').resolves(repeated)

      assert.deepEqual(await send(action, '{}', headers), [
        {
          status: 200,
          body: {
            data: { received: true, processed: false, eventType: 'an.event' },
            message: 'Event already processed',
          },
        },
      ])
    })

  test('{provider}: a failed event is refused without details and logged')
    .with(PROVIDERS)
    .run(async ({ assert }, { action, label, headers, logged }) => {
      const error = new Error('secret detail')
      sinon.stub(PaymentService.prototype, 'processWebhook').rejects(error)
      const log = sinon.stub(logger, 'error')

      assert.deepEqual(await send(action, '{}', headers), [FAILURE])
      assert.deepEqual(log.args as unknown[][], [
        [{ err: error, ...logged }, `${label} webhook processing failed`],
      ])
    })

  test('{provider}: a signature the provider does not accept is refused')
    .with(PROVIDERS)
    .run(async ({ assert }, { action, headers }) => {
      sinon.stub(logger, 'error')
      assert.deepEqual(await send(action, '{}', headers), [FAILURE])
    })

  test('a provider that is not configured refuses its webhooks', async ({ assert }) => {
    delete process.env.PADDLE_API_KEY
    const log = sinon.stub(logger, 'error')

    assert.deepEqual(await send('handlePaddle', '{}', { 'paddle-signature': 'ts=1;h1=ab' }), [
      FAILURE,
    ])
    const [details] = log.firstCall.args as unknown as [{ err: Error }]
    assert.equal(details.err.name, 'PaymentProviderConfigError')
  })

  test('Polar gets its signature even when the other two headers are missing', async ({
    assert,
  }) => {
    const process = sinon
      .stub(PaymentService.prototype, 'processWebhook')
      .resolves({ processed: true, eventType: 'an.event' })

    await send('handlePolar', '{}', { 'webhook-signature': 'v1,abcd' })

    assert.deepEqual(process.args, [['{}', '||v1,abcd']])
  })
})
