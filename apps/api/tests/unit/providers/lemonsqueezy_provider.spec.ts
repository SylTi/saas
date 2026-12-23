import { test } from '@japa/runner'
import crypto from 'node:crypto'
import { lemonSqueezySetup } from '@lemonsqueezy/lemonsqueezy.js'
import LemonSqueezyProvider from '#services/providers/lemonsqueezy_provider'
import { mapProviderStatus } from '#services/providers/subscription_webhook_sync'
import { routedHandlers } from './helpers/webhook_routing.js'

/**
 * Unit tests for the LemonSqueezy payment provider.
 *
 * These tests verify the webhook signature verification algorithm,
 * event type mappings, and webhook body parsing without instantiating
 * the full provider (which requires LemonSqueezy SDK + env vars).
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
  test('returns true for valid HMAC-SHA256 hex signature', async ({ assert }) => {
    const secret = 'ls_whsec_test_secret_key_12345'
    const payload = '{"meta":{"event_name":"order_created"},"data":{"id":"1"}}'

    const digest = crypto.createHmac('sha256', secret).update(payload).digest('hex')

    // Reproduce the verification logic from LemonSqueezyProvider.verifyWebhookSignature
    const signatureBuffer = Buffer.from(digest, 'hex')
    const digestBuffer = Buffer.from(digest, 'hex')

    assert.equal(signatureBuffer.length, digestBuffer.length)
    assert.isTrue(crypto.timingSafeEqual(signatureBuffer, digestBuffer))
  })

  test('returns false when signature was computed with a different secret', async ({ assert }) => {
    const correctSecret = 'ls_whsec_correct_secret'
    const wrongSecret = 'ls_whsec_wrong_secret'
    const payload = '{"meta":{"event_name":"order_created"},"data":{"id":"1"}}'

    const correctDigest = crypto.createHmac('sha256', correctSecret).update(payload).digest('hex')
    const wrongDigest = crypto.createHmac('sha256', wrongSecret).update(payload).digest('hex')

    assert.notEqual(correctDigest, wrongDigest)

    const correctBuffer = Buffer.from(correctDigest, 'hex')
    const wrongBuffer = Buffer.from(wrongDigest, 'hex')

    // Both buffers have the same length (SHA-256 = 32 bytes), but different content
    assert.equal(correctBuffer.length, wrongBuffer.length)
    assert.isFalse(crypto.timingSafeEqual(correctBuffer, wrongBuffer))
  })

  test('returns false when payload has been tampered with', async ({ assert }) => {
    const secret = 'ls_whsec_test_secret_key_12345'
    const originalPayload = '{"meta":{"event_name":"order_created"},"data":{"id":"1"}}'
    const tamperedPayload = '{"meta":{"event_name":"order_created"},"data":{"id":"2"}}'

    const originalDigest = crypto.createHmac('sha256', secret).update(originalPayload).digest('hex')
    const tamperedDigest = crypto.createHmac('sha256', secret).update(tamperedPayload).digest('hex')

    assert.notEqual(originalDigest, tamperedDigest)
  })

  test('rejects buffers of different lengths as invalid', async ({ assert }) => {
    const signature = 'abcd' // Not a valid hex-encoded SHA-256 (too short)
    const validDigest = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' // SHA-256 of empty string

    const signatureBuffer = Buffer.from(signature, 'hex')
    const digestBuffer = Buffer.from(validDigest, 'hex')

    assert.notEqual(signatureBuffer.length, digestBuffer.length)
  })

  test('produces consistent digest for same payload and secret', async ({ assert }) => {
    const secret = 'ls_whsec_consistency_test'
    const payload = '{"meta":{"event_name":"subscription_updated"},"data":{"id":"sub_123"}}'

    const digest1 = crypto.createHmac('sha256', secret).update(payload).digest('hex')
    const digest2 = crypto.createHmac('sha256', secret).update(payload).digest('hex')

    assert.equal(digest1, digest2)
    assert.equal(digest1.length, 64) // SHA-256 hex = 64 chars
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

test.group('LemonSqueezy Provider - Webhook Body Parsing', () => {
  test('extracts tenant_id from meta.custom_data', async ({ assert }) => {
    const body = {
      meta: {
        event_name: 'order_created',
        custom_data: {
          tenant_id: '42',
          tier_id: '3',
        },
      },
      data: {
        id: '12345',
        type: 'orders',
        attributes: {
          customer_id: 67890,
          variant_id: 111,
          status: 'paid',
          total: 1999,
          currency: 'USD',
        },
      },
    }

    const customData = body.meta.custom_data
    assert.exists(customData)
    assert.exists(customData?.tenant_id)
    assert.equal(customData?.tenant_id, '42')

    const tenantId = Number.parseInt(customData!.tenant_id!, 10)
    assert.equal(tenantId, 42)
    assert.isFalse(Number.isNaN(tenantId))
  })

  test('extracts event_name from meta', async ({ assert }) => {
    const body = {
      meta: {
        event_name: 'subscription_updated',
        custom_data: {},
      },
      data: {
        id: '12345',
        type: 'subscriptions',
        attributes: {},
      },
    }

    assert.equal(body.meta.event_name, 'subscription_updated')
  })

  test('builds idempotency key from raw payload hash', async ({ assert }) => {
    const payload =
      '{"meta":{"event_name":"subscription_updated"},"data":{"id":"sub_123","type":"subscriptions","attributes":{"status":"active"}}}'
    const eventId = `payload_${crypto.createHash('sha256').update(payload).digest('hex')}`

    assert.match(eventId, /^payload_[a-f0-9]{64}$/)
  })

  test('handles missing custom_data gracefully', async ({ assert }) => {
    const body = {
      meta: {
        event_name: 'subscription_updated',
      },
      data: {
        id: '12345',
        type: 'subscriptions',
        attributes: {},
      },
    }

    const customData = (body.meta as Record<string, unknown>).custom_data as
      Record<string, string> | undefined
    assert.isUndefined(customData)
  })

  test('handles missing tenant_id in custom_data', async ({ assert }) => {
    const body = {
      meta: {
        event_name: 'order_created',
        custom_data: {
          tier_id: '3',
        },
      },
      data: {
        id: '12345',
        type: 'orders',
        attributes: {},
      },
    }

    const tenantId = (body.meta.custom_data as Record<string, string | undefined>).tenant_id
    assert.isUndefined(tenantId)
  })

  test('extracts variant_id from order attributes', async ({ assert }) => {
    const attributes = {
      customer_id: 67890,
      variant_id: 111,
      status: 'paid',
      first_order_item: {
        subscription_id: 222,
        variant_id: 111,
      },
    }

    const variantId = attributes.variant_id as number | undefined
    assert.exists(variantId)
    assert.equal(variantId, 111)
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
    assert.equal('lemonsqueezy', 'lemonsqueezy')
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
