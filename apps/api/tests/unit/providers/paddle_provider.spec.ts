import { test } from '@japa/runner'
import crypto from 'node:crypto'
import sinon from 'sinon'
import app from '@adonisjs/core/services/app'
import { Paddle } from '@paddle/paddle-node-sdk'
import { DateTime } from 'luxon'
import PaymentCustomer from '#models/payment_customer'
import Price from '#models/price'
import PaddleProvider from '#services/providers/paddle_provider'
import { mapProviderStatus } from '#services/providers/subscription_webhook_sync'
import {
  deliverPaddle,
  paddleTransactionCompleted,
  useProviderEnv,
} from '../../functional/helpers/subscription_webhook_fixtures.js'
import { recordWebhooks } from './helpers/webhook_recorder.js'
import { routedHandlers } from './helpers/webhook_routing.js'

/**
 * Unit tests for the Paddle payment provider.
 *
 * They run the real provider on signed payloads, with test credentials and without a database.
 *
 * Paddle signature format: ts=TIMESTAMP;h1=HMAC_SHA256_HEX
 * HMAC is computed over: `${timestamp}:${rawPayload}`
 */

const SECRET = 'pdl_whsec_test_secret_key_12345'
const PAYLOAD = '{"event_type":"transaction.completed","data":{"id":"txn_01"}}'

function sign(payload: string, timestamp: number, secret = SECRET): string {
  return crypto.createHmac('sha256', secret).update(`${timestamp}:${payload}`).digest('hex')
}

test.group('Paddle Provider - Webhook Signature Verification', (group) => {
  let restoreEnv: () => void = () => {}

  group.each.setup(() => {
    restoreEnv = useProviderEnv()
  })
  group.each.teardown(() => restoreEnv())

  function verify(payload: string, signature: string): boolean {
    process.env.PADDLE_WEBHOOK_SECRET = SECRET
    return new PaddleProvider().verifyWebhookSignature(payload, signature)
  }

  const now = (): number => Math.floor(Date.now() / 1000)

  test('returns true for valid HMAC-SHA256 signature in ts=;h1= format', ({ assert }) => {
    const timestamp = now()
    assert.isTrue(verify(PAYLOAD, `ts=${timestamp};h1=${sign(PAYLOAD, timestamp)}`))
  })

  test('returns false when signature was computed with a different secret', ({ assert }) => {
    const timestamp = now()
    const hash = sign(PAYLOAD, timestamp, 'pdl_whsec_wrong_secret')
    assert.isFalse(verify(PAYLOAD, `ts=${timestamp};h1=${hash}`))
  })

  test('returns false when payload has been tampered with', ({ assert }) => {
    const timestamp = now()
    const tampered = PAYLOAD.replace('txn_01', 'txn_02')
    assert.isFalse(verify(tampered, `ts=${timestamp};h1=${sign(PAYLOAD, timestamp)}`))
  })

  test('returns false when timestamp is altered', ({ assert }) => {
    const timestamp = now()
    assert.isFalse(verify(PAYLOAD, `ts=${timestamp - 1};h1=${sign(PAYLOAD, timestamp)}`))
  })

  test('returns false when the ts= part is missing', ({ assert }) => {
    assert.isFalse(verify(PAYLOAD, `h1=${sign(PAYLOAD, now())}`))
  })

  test('returns false when the h1= part is missing', ({ assert }) => {
    assert.isFalse(verify(PAYLOAD, `ts=${now()}`))
  })

  test('returns false for an empty signature', ({ assert }) => {
    assert.isFalse(verify(PAYLOAD, ''))
  })

  test('returns false for a hash of another length', ({ assert }) => {
    assert.isFalse(verify(PAYLOAD, `ts=${now()};h1=abcd`))
  })

  test('rejects stale timestamps outside tolerance window', async ({ assert }) => {
    const provider = Object.create(PaddleProvider.prototype) as {
      verifyWebhookSignature: (rawPayload: string, signature: string) => boolean
    }

    const secret = 'pdl_whsec_test_secret_key_12345'
    const payload = '{"event_type":"transaction.completed","data":{"id":"txn_01"}}'
    const staleTimestamp = String(Math.floor(Date.now() / 1000) - 3600)
    const hash = crypto
      .createHmac('sha256', secret)
      .update(`${staleTimestamp}:${payload}`)
      .digest('hex')
    const signature = `ts=${staleTimestamp};h1=${hash}`

    const previousSecret = process.env.PADDLE_WEBHOOK_SECRET
    process.env.PADDLE_WEBHOOK_SECRET = secret

    try {
      const isValid = provider.verifyWebhookSignature(payload, signature)
      assert.isFalse(isValid)
    } finally {
      process.env.PADDLE_WEBHOOK_SECRET = previousSecret
    }
  })
})

test.group('Paddle Provider - Event Type Mapping', (group) => {
  let restoreEnv: () => void = () => {}

  group.each.setup(() => {
    restoreEnv = useProviderEnv()
  })
  group.each.teardown(() => {
    sinon.restore()
    restoreEnv()
  })

  test('routes Paddle event {eventType} to its handler')
    .with([
      { eventType: 'transaction.completed', handlers: ['handleCheckoutCompleted'] },
      { eventType: 'subscription.updated', handlers: ['handleSubscriptionUpdated'] },
      { eventType: 'subscription.canceled', handlers: ['handleSubscriptionDeleted'] },
      { eventType: 'transaction.payment_failed', handlers: ['handlePaymentFailed'] },
      { eventType: 'adjustment.created', handlers: ['handleAdjustment'] },
      { eventType: 'adjustment.updated', handlers: ['handleAdjustment'] },
      { eventType: 'subscription.created', handlers: [] },
      { eventType: 'transaction.created', handlers: [] },
      { eventType: 'customer.created', handlers: [] },
    ])
    .run(async ({ assert }, { eventType, handlers }) => {
      process.env.PADDLE_WEBHOOK_SECRET = SECRET
      const payload = JSON.stringify({
        event_id: 'evt_1',
        event_type: eventType,
        occurred_at: new Date().toISOString(),
        data: {
          id: 'resource_1',
          items: [],
          payments: [],
          billing_cycle: { interval: 'month', frequency: 1 },
          totals: {},
        },
      })
      const timestamp = Math.floor(Date.now() / 1000)
      const signature = `ts=${timestamp};h1=${sign(payload, timestamp)}`

      assert.deepEqual(await routedHandlers(new PaddleProvider(), payload, signature), handlers)
    })
})

test.group('Paddle Provider - Webhook Payload Parsing', (group) => {
  let restoreEnv: () => void = () => {}

  group.each.setup(() => {
    restoreEnv = useProviderEnv()
  })
  group.each.teardown(() => {
    sinon.restore()
    restoreEnv()
  })

  /** A completed checkout of tenant 42 with other custom data */
  function checkoutWith(customData: Record<string, string> | null): string {
    const event = JSON.parse(
      paddleTransactionCompleted({
        subscriptionId: 'sub_01h9xyz',
        priceId: 'pri_01h9ghi',
        tenantId: 42,
        periodEnd: DateTime.utc(2026, 4, 1),
        at: DateTime.utc(2026, 3, 1),
      })
    )
    event.data.custom_data = customData
    return JSON.stringify(event)
  }

  test('takes the tenant, subscription and price from the transaction', async ({ assert }) => {
    const recording = recordWebhooks()

    await deliverPaddle(checkoutWith({ tenant_id: '42', tier_id: '3' }))

    assert.containSubset(recording.created, [
      { tenantId: 42, providerSubscriptionId: 'sub_01h9xyz' },
    ])
    assert.deepEqual(recording.prices, ['pri_01h9ghi'])
  })

  test('throws when tenant_id is missing from customData', async ({ assert }) => {
    const recording = recordWebhooks()

    await assert.rejects(
      () => deliverPaddle(checkoutWith(null)),
      'Missing tenant_id in Paddle transaction custom data'
    )
    assert.isEmpty(recording.steps.filter((step) => step === 'commit'))
  })

  test('throws when tenant_id is not a number', async ({ assert }) => {
    recordWebhooks()

    await assert.rejects(
      () => deliverPaddle(checkoutWith({ tenant_id: 'not_a_number' })),
      'Invalid tenant_id in custom data: not_a_number'
    )
  })

  test('maps Paddle status {providerStatus} to {expected}')
    .with([
      { providerStatus: 'active', expected: 'active' },
      { providerStatus: 'trialing', expected: 'active' },
      { providerStatus: 'past_due', expected: 'active' },
      { providerStatus: 'canceled', expected: 'cancelled' },
      { providerStatus: 'paused', expected: 'cancelled' },
      { providerStatus: 'unknown_status', expected: 'expired' },
    ])
    .run(({ assert }, { providerStatus, expected }) => {
      assert.equal(mapProviderStatus('paddle', providerStatus), expected)
    })
})

test.group('Paddle Provider - API calls', (group) => {
  function createProvider(client: Paddle): PaddleProvider {
    return Object.assign(Object.create(PaddleProvider.prototype), {
      name: 'paddle',
      paddle: client,
    })
  }

  group.each.teardown(() => {
    sinon.restore()
    Reflect.deleteProperty(app, 'inTest')
  })

  test('cancels at the end of the paid period', async ({ assert }) => {
    const client = new Paddle('pdl_test_key')
    const cancel = sinon.stub(client.subscriptions, 'cancel').resolves()

    await createProvider(client).cancelSubscription('sub_1')

    assert.deepEqual(cancel.firstCall.args, ['sub_1', { effectiveFrom: 'next_billing_period' }])
  })

  test('replaces a scheduled pause, which blocks the cancellation', async ({ assert }) => {
    const client = new Paddle('pdl_test_key')
    const locked = new Error('subscription_locked_pending_changes')
    const cancel = sinon.stub(client.subscriptions, 'cancel').resolves()
    cancel.onFirstCall().rejects(locked)
    const get = sinon.stub(client.subscriptions, 'get')
    get.resolves({ status: 'active', scheduledChange: { action: 'pause' } } as never)
    const update = sinon.stub(client.subscriptions, 'update').resolves()

    await createProvider(client).cancelSubscription('sub_1')

    assert.deepEqual(update.args, [['sub_1', { scheduledChange: null }]])
    assert.isTrue(cancel.secondCall.calledAfter(update.firstCall))
    assert.equal(cancel.callCount, 2)

    // Any other refusal is reported, and nothing is changed
    cancel.onThirdCall().rejects(locked)
    get.resolves({ status: 'active', scheduledChange: null } as never)
    await assert.rejects(() => createProvider(client).cancelSubscription('sub_1'), locked.message)
    assert.isTrue(update.calledOnce)
  })

  test('cancels a paused subscription immediately, the only way Paddle accepts', async ({
    assert,
  }) => {
    const client = new Paddle('pdl_test_key')
    const cancel = sinon.stub(client.subscriptions, 'cancel').resolves()
    cancel.onFirstCall().rejects(new Error('subscription_cannot_be_canceled'))
    const paused = { status: 'paused', scheduledChange: { action: 'resume' } }
    sinon.stub(client.subscriptions, 'get').resolves(paused as never)
    const update = sinon.stub(client.subscriptions, 'update').resolves()

    await createProvider(client).cancelSubscription('sub_1')

    assert.deepEqual(cancel.secondCall.args, ['sub_1', { effectiveFrom: 'immediately' }])
    assert.isFalse(update.called)
  })

  test('reports ended and non-renewing subscriptions as cancelled', async ({ assert }) => {
    const client = new Paddle('pdl_test_key')
    const get = sinon.stub(client.subscriptions, 'get')
    const isCancelled = (status: string, action: string | null): Promise<boolean> => {
      get.resolves({ status, scheduledChange: action ? { action } : null } as never)
      return createProvider(client).isSubscriptionCancelled('sub_1')
    }

    assert.isTrue(await isCancelled('canceled', null))
    assert.isTrue(await isCancelled('active', 'cancel'))
    assert.isFalse(await isCancelled('active', 'pause'))
    assert.isFalse(await isCancelled('active', null))
  })

  test('fails when Paddle returns no checkout URL', async ({ assert }) => {
    // The provider skips the API in tests; this test needs the call, on a stubbed client
    Object.defineProperty(app, 'inTest', { value: false, configurable: true })
    const price = { providerPriceId: 'pri_1', product: { tierId: 2 } }
    const query = {
      where: sinon.stub().returnsThis(),
      preload: sinon.stub().returnsThis(),
      firstOrFail: sinon.stub().resolves(price),
    }
    sinon.stub(Price, 'query').returns(query as unknown as ReturnType<typeof Price.query>)
    sinon.stub(PaymentCustomer, 'findByTenant').resolves(null)
    const client = new Paddle('pdl_test_key')
    const create = sinon.stub(client.transactions, 'create')
    create.resolves({ id: 'txn_1', checkout: null } as Awaited<ReturnType<typeof create>>)

    await assert.rejects(
      () =>
        createProvider(client).createCheckoutSession({
          tenant: { tenantId: 1, email: 'owner@example.test' },
          priceId: 1,
          successUrl: 'https://app.example.test/success',
          cancelUrl: 'https://app.example.test/cancel',
        }),
      'Failed to create Paddle checkout'
    )
    assert.isTrue(create.calledOnce)
  })
})

test.group('Paddle Provider - Constructor Validation', () => {
  test('provider name is paddle', async ({ assert }) => {
    const restoreEnv = useProviderEnv()
    try {
      assert.equal(new PaddleProvider().name, 'paddle')
    } finally {
      restoreEnv()
    }
  })

  test('PaymentProviderConfigError has correct structure for paddle', async ({ assert }) => {
    const { PaymentProviderConfigError } = await import('#exceptions/billing_errors')
    const error = new PaymentProviderConfigError('paddle', 'PADDLE_API_KEY')

    assert.equal(error.name, 'PaymentProviderConfigError')
    assert.equal(error.provider, 'paddle')
    assert.equal(error.missingVar, 'PADDLE_API_KEY')
    assert.equal(error.code, 'PAYMENT_PROVIDER_CONFIG_ERROR')
    assert.include(error.message, 'paddle')
    assert.include(error.message, 'PADDLE_API_KEY')
    assert.instanceOf(error, Error)
  })

  test('WebhookVerificationError has correct structure for paddle', async ({ assert }) => {
    const { WebhookVerificationError } = await import('#exceptions/billing_errors')
    const error = new WebhookVerificationError('paddle', 'PADDLE_WEBHOOK_SECRET is not configured')

    assert.equal(error.name, 'WebhookVerificationError')
    assert.equal(error.provider, 'paddle')
    assert.equal(error.code, 'WEBHOOK_VERIFICATION_ERROR')
    assert.include(error.message, 'paddle')
    assert.instanceOf(error, Error)
  })
})
