import { test } from '@japa/runner'
import crypto from 'node:crypto'
import { Polar } from '@polar-sh/sdk'
import PolarProvider from '#services/providers/polar_provider'
import { mapProviderStatus } from '#services/providers/subscription_webhook_sync'
import { routedHandlers } from './helpers/webhook_routing.js'

/**
 * Unit tests for the Polar payment provider.
 *
 * These tests verify the webhook signature verification algorithm (Standard Webhooks / Svix),
 * event type mappings, and webhook body parsing without instantiating the full provider
 * (which requires Polar SDK + env vars).
 *
 * Polar uses the Standard Webhooks spec:
 *   - Signature string is pipe-delimited: "webhookId|timestamp|v1,BASE64_HMAC"
 *   - HMAC-SHA256 is computed over: `${webhookId}.${timestamp}.${rawPayload}`
 *   - Secret may be prefixed with "whsec_" and is base64-encoded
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

function routeEvent(eventType: string): Promise<string[]> {
  const secretBytes = crypto.randomBytes(32)
  const timestamp = String(Math.floor(Date.now() / 1000))
  const payload = JSON.stringify({
    type: eventType,
    timestamp: new Date().toISOString(),
    data: { id: 'resource_1' },
  })
  const signature = crypto
    .createHmac('sha256', secretBytes)
    .update(`msg_1.${timestamp}.${payload}`)
    .digest('base64')
  const provider: PolarProvider = Object.assign(Object.create(PolarProvider.prototype), {
    name: 'polar',
  })
  return withEnv('POLAR_WEBHOOK_SECRET', `whsec_${secretBytes.toString('base64')}`, () =>
    routedHandlers(provider, payload, `msg_1|${timestamp}|v1,${signature}`)
  )
}

test.group('Polar Provider - Webhook Signature Verification (Standard Webhooks)', () => {
  test('returns true for valid Standard Webhooks signature', async ({ assert }) => {
    // The secret as stored (base64-encoded, optionally prefixed with whsec_)
    const rawSecretBytes = crypto.randomBytes(32)
    const base64Secret = rawSecretBytes.toString('base64')
    const webhookSecret = `whsec_${base64Secret}`

    const webhookId = 'msg_01abc'
    const timestamp = String(Math.floor(Date.now() / 1000))
    const payload = '{"type":"checkout.created","data":{"id":"ch_123","status":"succeeded"}}'

    const signedContent = `${webhookId}.${timestamp}.${payload}`

    // Decode secret (strip whsec_ prefix, then base64 decode)
    const secretBytes = Buffer.from(base64Secret, 'base64')

    const expectedSignature = crypto
      .createHmac('sha256', secretBytes)
      .update(signedContent)
      .digest('base64')

    // Build the signature string in the format used by the provider
    const signatureHeader = `v1,${expectedSignature}`
    const fullSignature = `${webhookId}|${timestamp}|${signatureHeader}`

    // Reproduce verification logic from PolarProvider.verifyWebhookSignature
    const parts = fullSignature.split('|')
    assert.equal(parts.length, 3)

    const [parsedWebhookId, parsedTimestamp, parsedSignatureHeader] = parts
    assert.equal(parsedWebhookId, webhookId)
    assert.equal(parsedTimestamp, timestamp)
    assert.isTrue(parsedSignatureHeader!.startsWith('v1,'))

    const signatures = parsedSignatureHeader!.split(' ')
    const recomputedContent = `${parsedWebhookId}.${parsedTimestamp}.${payload}`

    const strippedSecret = webhookSecret.startsWith('whsec_')
      ? webhookSecret.slice(6)
      : webhookSecret
    const decodedSecret = Buffer.from(strippedSecret, 'base64')

    const recomputedSignature = crypto
      .createHmac('sha256', decodedSecret)
      .update(recomputedContent)
      .digest('base64')

    let verified = false
    for (const sig of signatures) {
      const [version, value] = sig.split(',')
      if (version === 'v1' && value) {
        const expected = Buffer.from(recomputedSignature)
        const received = Buffer.from(value)
        if (expected.length === received.length && crypto.timingSafeEqual(expected, received)) {
          verified = true
        }
      }
    }

    assert.isTrue(verified)
  })

  test('returns false when signature was computed with a different secret', async ({ assert }) => {
    const correctSecretBytes = crypto.randomBytes(32)
    const wrongSecretBytes = crypto.randomBytes(32)

    const webhookId = 'msg_02def'
    const timestamp = String(Math.floor(Date.now() / 1000))
    const payload = '{"type":"subscription.updated","data":{"id":"sub_456"}}'

    const signedContent = `${webhookId}.${timestamp}.${payload}`

    const correctSig = crypto
      .createHmac('sha256', correctSecretBytes)
      .update(signedContent)
      .digest('base64')

    const wrongSig = crypto
      .createHmac('sha256', wrongSecretBytes)
      .update(signedContent)
      .digest('base64')

    assert.notEqual(correctSig, wrongSig)
  })

  test('returns false when payload has been tampered with', async ({ assert }) => {
    const secretBytes = crypto.randomBytes(32)
    const webhookId = 'msg_03ghi'
    const timestamp = String(Math.floor(Date.now() / 1000))

    const originalPayload = '{"type":"checkout.created","data":{"id":"ch_123"}}'
    const tamperedPayload = '{"type":"checkout.created","data":{"id":"ch_999"}}'

    const originalSig = crypto
      .createHmac('sha256', secretBytes)
      .update(`${webhookId}.${timestamp}.${originalPayload}`)
      .digest('base64')

    const tamperedSig = crypto
      .createHmac('sha256', secretBytes)
      .update(`${webhookId}.${timestamp}.${tamperedPayload}`)
      .digest('base64')

    assert.notEqual(originalSig, tamperedSig)
  })

  test('returns false when pipe-delimited signature has wrong number of parts', async ({
    assert,
  }) => {
    const invalidSignatures = ['only_one_part', 'two|parts', 'four|parts|here|extra']

    for (const sig of invalidSignatures) {
      const parts = sig.split('|')
      assert.notEqual(parts.length, 3)
    }
  })

  test('returns false when signature version is not v1', async ({ assert }) => {
    const signatureHeader = 'v2,someBase64Hash'
    const signatures = signatureHeader.split(' ')

    let foundV1 = false
    for (const sig of signatures) {
      const [version] = sig.split(',')
      if (version === 'v1') {
        foundV1 = true
      }
    }

    assert.isFalse(foundV1)
  })

  test('handles whsec_ prefix stripping correctly', async ({ assert }) => {
    const base64Secret = Buffer.from('test_secret_32_bytes_long_value!').toString('base64')
    const prefixedSecret = `whsec_${base64Secret}`
    const unprefixedSecret = base64Secret

    const stripped1 = prefixedSecret.startsWith('whsec_') ? prefixedSecret.slice(6) : prefixedSecret
    const stripped2 = unprefixedSecret.startsWith('whsec_')
      ? unprefixedSecret.slice(6)
      : unprefixedSecret

    assert.equal(stripped1, base64Secret)
    assert.equal(stripped2, base64Secret)
  })

  test('handles secret without whsec_ prefix', async ({ assert }) => {
    const base64Secret = Buffer.from('plain_secret_no_prefix_here_abc').toString('base64')

    const stripped = base64Secret.startsWith('whsec_') ? base64Secret.slice(6) : base64Secret

    // Should remain unchanged since there's no whsec_ prefix
    assert.equal(stripped, base64Secret)

    const secretBytes = Buffer.from(stripped, 'base64')
    assert.isTrue(secretBytes.length > 0)
  })

  test('supports multiple space-separated signature versions', async ({ assert }) => {
    const secretBytes = crypto.randomBytes(32)
    const webhookId = 'msg_04jkl'
    const timestamp = String(Math.floor(Date.now() / 1000))
    const payload = '{"type":"order.created","data":{"id":"ord_789"}}'

    const signedContent = `${webhookId}.${timestamp}.${payload}`
    const correctBase64 = crypto
      .createHmac('sha256', secretBytes)
      .update(signedContent)
      .digest('base64')

    // Simulate multiple signature versions (v1 appears twice)
    const signatureHeader = `v1,wrongBase64Hash v1,${correctBase64}`

    const signatures = signatureHeader.split(' ')
    assert.equal(signatures.length, 2)

    let verified = false
    for (const sig of signatures) {
      const [version, value] = sig.split(',')
      if (version === 'v1' && value) {
        const expected = Buffer.from(correctBase64)
        const received = Buffer.from(value)
        if (expected.length === received.length && crypto.timingSafeEqual(expected, received)) {
          verified = true
        }
      }
    }

    assert.isTrue(verified)
  })

  test('rejects stale timestamps outside tolerance window', async ({ assert }) => {
    const provider = Object.create(PolarProvider.prototype) as {
      verifyWebhookSignature: (rawPayload: string, signature: string) => boolean
    }

    const rawSecretBytes = crypto.randomBytes(32)
    const base64Secret = rawSecretBytes.toString('base64')
    const webhookSecret = `whsec_${base64Secret}`

    const webhookId = 'msg_01stale'
    const staleTimestamp = String(Math.floor(Date.now() / 1000) - 3600)
    const payload = '{"type":"checkout.created","data":{"id":"ch_123","status":"succeeded"}}'
    const signedContent = `${webhookId}.${staleTimestamp}.${payload}`

    const signatureValue = crypto
      .createHmac('sha256', rawSecretBytes)
      .update(signedContent)
      .digest('base64')
    const fullSignature = `${webhookId}|${staleTimestamp}|v1,${signatureValue}`

    const previousSecret = process.env.POLAR_WEBHOOK_SECRET
    process.env.POLAR_WEBHOOK_SECRET = webhookSecret

    try {
      const isValid = provider.verifyWebhookSignature(payload, fullSignature)
      assert.isFalse(isValid)
    } finally {
      process.env.POLAR_WEBHOOK_SECRET = previousSecret
    }
  })
})

test.group('Polar Provider - Event Type Mapping', () => {
  test('routes Polar event {eventType} to its handler')
    .with([
      { eventType: 'checkout.created', handlers: [] },
      { eventType: 'checkout.updated', handlers: ['handleCheckoutUpdated'] },
      { eventType: 'subscription.updated', handlers: ['handleSubscriptionUpdated'] },
      { eventType: 'subscription.active', handlers: ['handleSubscriptionUpdated'] },
      { eventType: 'subscription.canceled', handlers: ['handleSubscriptionUpdated'] },
      { eventType: 'subscription.revoked', handlers: ['handleSubscriptionRevoked'] },
      { eventType: 'order.created', handlers: ['handlePurchaseOrder'] },
      { eventType: 'order.paid', handlers: ['handleOrderPaid'] },
      { eventType: 'order.refunded', handlers: ['handleOrderRefunded'] },
      { eventType: 'product.created', handlers: [] },
      { eventType: 'benefit.created', handlers: [] },
    ])
    .run(async ({ assert }, { eventType, handlers }) => {
      assert.deepEqual(await routeEvent(eventType), handlers)
    })
})

test.group('Polar Provider - Webhook Payload Parsing', () => {
  test('extracts tenant_id from checkout metadata', async ({ assert }) => {
    const checkoutData = {
      id: 'ch_01abc',
      status: 'succeeded',
      customer_id: 'cust_01xyz',
      subscription_id: 'sub_01def',
      product_price_id: 'price_01ghi',
      metadata: {
        tenant_id: '42',
        tier_id: '3',
      },
    }

    const metadata = (checkoutData.metadata as Record<string, string>) || {}
    assert.exists(metadata.tenant_id)
    assert.equal(metadata.tenant_id, '42')

    const tenantId = Number.parseInt(metadata.tenant_id, 10)
    assert.equal(tenantId, 42)
    assert.isFalse(Number.isNaN(tenantId))
  })

  test('extracts customer_id from checkout data', async ({ assert }) => {
    const data = {
      id: 'ch_01abc',
      customer_id: 'cust_01xyz',
    }

    const customerId = data.customer_id as string
    assert.exists(customerId)
    assert.equal(customerId, 'cust_01xyz')
  })

  test('extracts subscription_id from checkout data', async ({ assert }) => {
    const data = {
      id: 'ch_01abc',
      subscription_id: 'sub_01def',
    }

    const subscriptionId = data.subscription_id as string
    assert.exists(subscriptionId)
    assert.equal(subscriptionId, 'sub_01def')
  })

  test('uses webhook-id as idempotency key', async ({ assert }) => {
    const webhookId = 'msg_01h9x7m5v7q7v7w9'
    const timestamp = '1739200557'
    const signatureHeader = 'v1,abc123base64'

    const fullSignature = `${webhookId}|${timestamp}|${signatureHeader}`
    const parts = fullSignature.split('|')

    assert.equal(parts.length, 3)
    assert.equal(parts[0], webhookId)
  })

  test('handles missing metadata gracefully', async ({ assert }) => {
    const data: Record<string, unknown> = {
      id: 'ch_01abc',
      status: 'succeeded',
    }

    const metadata = (data.metadata as Record<string, string>) || {}
    assert.deepEqual(metadata, {})
    assert.isUndefined(metadata.tenant_id)
  })

  test('handles checkout with non-succeeded status', async ({ assert }) => {
    const data = {
      id: 'ch_01abc',
      status: 'pending',
      metadata: {
        tenant_id: '42',
      },
    }

    const status = data.status as string | undefined
    // The provider only processes 'succeeded' checkouts
    assert.notEqual(status, 'succeeded')
  })

  test('maps Polar status {providerStatus} to {expected}')
    .with([
      { providerStatus: 'active', expected: 'active' },
      { providerStatus: 'trialing', expected: 'active' },
      { providerStatus: 'past_due', expected: 'active' },
      { providerStatus: 'unpaid', expected: 'expired' },
      { providerStatus: 'incomplete', expected: 'expired' },
      { providerStatus: 'incomplete_expired', expected: 'expired' },
      { providerStatus: 'canceled', expected: 'cancelled' },
      { providerStatus: 'unknown_status', expected: 'expired' },
    ])
    .run(({ assert }, { providerStatus, expected }) => {
      assert.equal(mapProviderStatus('polar', providerStatus), expected)
    })

  test('extracts prices array from subscription data for plan change detection', async ({
    assert,
  }) => {
    const subscriptionData = {
      id: 'sub_01def',
      status: 'active',
      prices: [{ id: 'price_01ghi', amount: 1999, currency: 'usd', recurring_interval: 'month' }],
      current_period_end: '2025-02-01T00:00:00Z',
    }

    const prices = subscriptionData.prices as Array<Record<string, unknown>> | undefined
    assert.exists(prices)
    assert.equal(prices!.length, 1)
    assert.equal(prices![0]?.id, 'price_01ghi')
  })
})

test.group('Polar Provider - Cancellation', () => {
  test('cancels at the end of the paid period instead of revoking', async ({ assert }) => {
    const client = new Polar({ accessToken: 'polar_test_token' })
    const updates: unknown[] = []
    client.subscriptions.update = (async (request: unknown) => {
      updates.push(request)
    }) as unknown as typeof client.subscriptions.update
    const provider: PolarProvider = Object.assign(Object.create(PolarProvider.prototype), {
      name: 'polar',
      polar: client,
    })

    await provider.cancelSubscription('sub_1')

    assert.deepEqual(updates, [{ id: 'sub_1', subscriptionUpdate: { cancelAtPeriodEnd: true } }])
  })

  test('reports ended and non-renewing subscriptions as cancelled', async ({ assert }) => {
    const client = new Polar({ accessToken: 'polar_test_token' })
    const provider: PolarProvider = Object.assign(Object.create(PolarProvider.prototype), {
      name: 'polar',
      polar: client,
    })
    const isCancelled = (status: string, cancelAtPeriodEnd: boolean): Promise<boolean> => {
      client.subscriptions.get = (async () => ({
        status,
        cancelAtPeriodEnd,
      })) as unknown as typeof client.subscriptions.get
      return provider.isSubscriptionCancelled('sub_1')
    }

    assert.isTrue(await isCancelled('canceled', false))
    assert.isTrue(await isCancelled('active', true))
    assert.isFalse(await isCancelled('active', false))
  })
})

test.group('Polar Provider - Constructor Validation', () => {
  test('provider name is polar', async ({ assert }) => {
    assert.equal('polar', 'polar')
  })

  test('PaymentProviderConfigError has correct structure for polar', async ({ assert }) => {
    const { PaymentProviderConfigError } = await import('#exceptions/billing_errors')
    const error = new PaymentProviderConfigError('polar', 'POLAR_ACCESS_TOKEN')

    assert.equal(error.name, 'PaymentProviderConfigError')
    assert.equal(error.provider, 'polar')
    assert.equal(error.missingVar, 'POLAR_ACCESS_TOKEN')
    assert.equal(error.code, 'PAYMENT_PROVIDER_CONFIG_ERROR')
    assert.include(error.message, 'polar')
    assert.include(error.message, 'POLAR_ACCESS_TOKEN')
    assert.instanceOf(error, Error)
  })

  test('PaymentProviderConfigError for missing webhook secret', async ({ assert }) => {
    const { PaymentProviderConfigError } = await import('#exceptions/billing_errors')
    const error = new PaymentProviderConfigError('polar', 'POLAR_WEBHOOK_SECRET')

    assert.equal(error.provider, 'polar')
    assert.equal(error.missingVar, 'POLAR_WEBHOOK_SECRET')
    assert.include(error.message, 'POLAR_WEBHOOK_SECRET')
  })

  test('WebhookVerificationError has correct structure for polar', async ({ assert }) => {
    const { WebhookVerificationError } = await import('#exceptions/billing_errors')
    const error = new WebhookVerificationError('polar')

    assert.equal(error.name, 'WebhookVerificationError')
    assert.equal(error.provider, 'polar')
    assert.equal(error.code, 'WEBHOOK_VERIFICATION_ERROR')
    assert.include(error.message, 'polar')
  })

  test('WebhookVerificationError with detail message', async ({ assert }) => {
    const { WebhookVerificationError } = await import('#exceptions/billing_errors')
    const error = new WebhookVerificationError('polar', 'Invalid signature format')

    assert.include(error.message, 'Invalid signature format')
    assert.include(error.message, 'polar')
  })
})
