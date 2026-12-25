import { test } from '@japa/runner'
import crypto from 'node:crypto'
import sinon from 'sinon'
import { lemonSqueezySetup } from '@lemonsqueezy/lemonsqueezy.js'
import LemonSqueezyProvider from '#services/providers/lemonsqueezy_provider'
import { mapProviderStatus } from '#services/providers/subscription_webhook_sync'
import { DRIVERS, useProviderEnv } from '../../functional/helpers/subscription_webhook_fixtures.js'
import { recordWebhooks } from './helpers/webhook_recorder.js'
import { routedHandlers } from './helpers/webhook_routing.js'

/**
 * Unit tests for the LemonSqueezy payment provider.
 *
 * They run the real provider on signed payloads, with test credentials and without a database.
 *
 * LemonSqueezy signature format: HMAC-SHA256 hex digest of the raw payload body
 */

/** Set an environment variable for the duration of a callback */
async function withEnv<T>(key: string, value: string, callback: () => Promise<T>): Promise<T> {
  const previous = process.env[key]
  process.env[key] = value
  try {
    return await callback()
  } finally {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  }
}

function createProvider(): LemonSqueezyProvider {
  return Object.assign(Object.create(LemonSqueezyProvider.prototype), { name: 'lemonsqueezy' })
}

function routeEvent(eventType: string): Promise<string[]> {
  const secret = 'ls_whsec_test_secret_key_12345'
  const payload = JSON.stringify({
    meta: { event_name: eventType },
    data: { id: '1', type: 'subscriptions', attributes: {} },
  })
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('hex')
  return withEnv('LEMONSQUEEZY_WEBHOOK_SECRET', secret, () =>
    routedHandlers(createProvider(), payload, signature)
  )
}

test.group('LemonSqueezy Provider - Webhook Signature Verification', () => {
  const secret = 'ls_whsec_test_secret_key_12345'
  const payload = '{"meta":{"event_name":"order_created"},"data":{"id":"1"}}'

  function sign(content: string, key = secret): string {
    return crypto.createHmac('sha256', key).update(content).digest('hex')
  }

  function verify(content: string, signature: string): Promise<boolean> {
    return withEnv('LEMONSQUEEZY_WEBHOOK_SECRET', secret, async () =>
      createProvider().verifyWebhookSignature(content, signature)
    )
  }

  test('returns true for valid HMAC-SHA256 hex signature', async ({ assert }) => {
    assert.isTrue(await verify(payload, sign(payload)))
  })

  test('returns false when signature was computed with a different secret', async ({ assert }) => {
    assert.isFalse(await verify(payload, sign(payload, 'ls_whsec_wrong_secret')))
  })

  test('returns false when payload has been tampered with', async ({ assert }) => {
    const tampered = '{"meta":{"event_name":"order_created"},"data":{"id":"2"}}'
    assert.isFalse(await verify(tampered, sign(payload)))
  })

  test('returns false for a signature of another length', async ({ assert }) => {
    assert.isFalse(await verify(payload, 'abcd'))
    assert.isFalse(await verify(payload, ''))
  })

  test('accepts the same payload and signature again', async ({ assert }) => {
    // The signature has no timestamp; repeated deliveries are recognised by their event ID
    assert.isTrue(await verify(payload, sign(payload)))
    assert.isTrue(await verify(payload, sign(payload)))
  })
})

test.group('LemonSqueezy Provider - Event Type Mapping', () => {
  test('routes LemonSqueezy event {eventType} to its handler')
    .with([
      { eventType: 'order_created', handlers: ['handleOrderCreated'] },
      { eventType: 'subscription_created', handlers: ['handleSubscriptionCreated'] },
      { eventType: 'subscription_updated', handlers: ['handleSubscriptionUpdated'] },
      { eventType: 'subscription_cancelled', handlers: ['handleSubscriptionUpdated'] },
      { eventType: 'subscription_expired', handlers: ['handleSubscriptionExpired'] },
      { eventType: 'subscription_payment_failed', handlers: ['handlePaymentFailed'] },
      { eventType: 'subscription_payment_success', handlers: ['handlePaymentSucceeded'] },
      { eventType: 'order_refunded', handlers: ['handleOrderRefunded'] },
      { eventType: 'license_key_created', handlers: [] },
    ])
    .run(async ({ assert }, { eventType, handlers }) => {
      assert.deepEqual(await routeEvent(eventType), handlers)
    })
})

test.group('LemonSqueezy Provider - Webhook Body Parsing', (group) => {
  let restoreEnv: () => void = () => {}

  group.each.setup(() => {
    restoreEnv = useProviderEnv()
  })
  group.each.teardown(() => {
    sinon.restore()
    restoreEnv()
  })

  function webhook(eventName: string, customData?: Record<string, string>): string {
    return JSON.stringify({
      meta: { event_name: eventName, custom_data: customData },
      data: {
        id: '12345',
        type: 'subscriptions',
        attributes: { customer_id: 67890, variant_id: 111, status: 'active' },
      },
    })
  }

  test('takes the tenant, subscription and variant from subscription_created', async ({
    assert,
  }) => {
    const recording = recordWebhooks()

    await DRIVERS.lemonsqueezy().deliver(
      webhook('subscription_created', { tenant_id: '42', tier_id: '3' })
    )

    assert.containSubset(recording.created, [{ tenantId: 42, providerSubscriptionId: '12345' }])
    assert.deepEqual(recording.prices, ['111'])
    assert.include(recording.steps, 'customer 67890 of 42 at lemonsqueezy')
  })

  test('takes the event type from meta', async ({ assert }) => {
    recordWebhooks()
    const result = await DRIVERS.lemonsqueezy().deliver(webhook('subscription_updated', {}))
    assert.equal(result.eventType, 'subscription_updated')
  })

  test('builds idempotency key from raw payload hash', async ({ assert }) => {
    const recording = recordWebhooks()
    const payload = webhook('subscription_updated')

    await DRIVERS.lemonsqueezy().deliver(payload)

    const hash = crypto.createHash('sha256').update(payload).digest('hex')
    assert.equal(recording.claims[0].eventId, `payload_${hash}`)
  })

  test('an update needs no custom_data', async ({ assert }) => {
    recordWebhooks()
    const result = await DRIVERS.lemonsqueezy().deliver(webhook('subscription_updated'))
    assert.isTrue(result.processed)
  })

  test('a new subscription without tenant_id is refused')
    .with([undefined, { tier_id: '3' }])
    .run(async ({ assert }, customData) => {
      recordWebhooks()
      await assert.rejects(
        () => DRIVERS.lemonsqueezy().deliver(webhook('subscription_created', customData)),
        'Missing tenant_id in LemonSqueezy webhook custom_data'
      )
    })

  test('maps LemonSqueezy status {providerStatus} to {expected}')
    .with([
      { providerStatus: 'active', expected: 'active' },
      { providerStatus: 'on_trial', expected: 'active' },
      { providerStatus: 'past_due', expected: 'active' },
      { providerStatus: 'cancelled', expected: 'active' },
      { providerStatus: 'expired', expected: 'expired' },
      { providerStatus: 'unpaid', expected: 'expired' },
      { providerStatus: 'paused', expected: 'cancelled' },
      { providerStatus: 'unknown_status', expected: 'expired' },
    ])
    .run(({ assert }, { providerStatus, expected }) => {
      assert.equal(mapProviderStatus('lemonsqueezy', providerStatus), expected)
    })
})

test.group('LemonSqueezy Provider - Cancellation', (group) => {
  const originalFetch = globalThis.fetch
  group.each.teardown(() => {
    globalThis.fetch = originalFetch
  })

  function respondWith(status: number, body: unknown): string[] {
    const requests: string[] = []
    lemonSqueezySetup({ apiKey: 'ls_test_key' })
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      requests.push(`${init.method} ${url}`)
      return new Response(JSON.stringify(body), { status })
    }) as typeof fetch
    return requests
  }

  test('cancels the subscription at LemonSqueezy', async ({ assert }) => {
    const requests = respondWith(200, { data: { id: '42' } })
    await createProvider().cancelSubscription('42')
    assert.deepEqual(requests, ['DELETE https://api.lemonsqueezy.com/v1/subscriptions/42'])
  })

  test('reports ended and non-renewing subscriptions as cancelled', async ({ assert }) => {
    const isCancelled = (status: string, cancelled: boolean): Promise<boolean> => {
      respondWith(200, { data: { id: '42', attributes: { status, cancelled } } })
      return createProvider().isSubscriptionCancelled('42')
    }

    assert.isTrue(await isCancelled('cancelled', true))
    assert.isTrue(await isCancelled('expired', false))
    assert.isFalse(await isCancelled('active', false))
  })

  test('rejects when LemonSqueezy refuses the cancellation', async ({ assert }) => {
    respondWith(404, { errors: [{ detail: 'Not found' }] })
    await assert.rejects(
      () => createProvider().cancelSubscription('42'),
      /LemonSqueezy subscription cancellation failed/
    )
  })
})

test.group('LemonSqueezy Provider - Constructor Validation', () => {
  test('provider name is lemonsqueezy', async ({ assert }) => {
    const restoreEnv = useProviderEnv()
    try {
      assert.equal(new LemonSqueezyProvider().name, 'lemonsqueezy')
    } finally {
      restoreEnv()
    }
  })

  test('PaymentProviderConfigError has correct structure for lemonsqueezy API key', async ({
    assert,
  }) => {
    const { PaymentProviderConfigError } = await import('#exceptions/billing_errors')
    const error = new PaymentProviderConfigError('lemonsqueezy', 'LEMONSQUEEZY_API_KEY')

    assert.equal(error.name, 'PaymentProviderConfigError')
    assert.equal(error.provider, 'lemonsqueezy')
    assert.equal(error.missingVar, 'LEMONSQUEEZY_API_KEY')
    assert.equal(error.code, 'PAYMENT_PROVIDER_CONFIG_ERROR')
    assert.include(error.message, 'lemonsqueezy')
    assert.include(error.message, 'LEMONSQUEEZY_API_KEY')
  })

  test('PaymentProviderConfigError has correct structure for lemonsqueezy store ID', async ({
    assert,
  }) => {
    const { PaymentProviderConfigError } = await import('#exceptions/billing_errors')
    const error = new PaymentProviderConfigError('lemonsqueezy', 'LEMONSQUEEZY_STORE_ID')

    assert.equal(error.provider, 'lemonsqueezy')
    assert.equal(error.missingVar, 'LEMONSQUEEZY_STORE_ID')
    assert.include(error.message, 'LEMONSQUEEZY_STORE_ID')
  })

  test('WebhookVerificationError has correct structure for lemonsqueezy', async ({ assert }) => {
    const { WebhookVerificationError } = await import('#exceptions/billing_errors')
    const error = new WebhookVerificationError(
      'lemonsqueezy',
      'LEMONSQUEEZY_WEBHOOK_SECRET is not configured'
    )

    assert.equal(error.name, 'WebhookVerificationError')
    assert.equal(error.provider, 'lemonsqueezy')
    assert.equal(error.code, 'WEBHOOK_VERIFICATION_ERROR')
    assert.include(error.message, 'lemonsqueezy')
  })
})
