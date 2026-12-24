import { test } from '@japa/runner'
import crypto from 'node:crypto'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import { Polar } from '@polar-sh/sdk'
import PolarProvider from '#services/providers/polar_provider'
import { mapProviderStatus } from '#services/providers/subscription_webhook_sync'
import {
  DRIVERS,
  polarCheckout,
  polarEvent,
  useProviderEnv,
} from '../../functional/helpers/subscription_webhook_fixtures.js'
import { LOCAL_TIER_ID, localSubscription, recordWebhooks } from './helpers/webhook_recorder.js'
import { routedHandlers } from './helpers/webhook_routing.js'

/**
 * Unit tests for the Polar payment provider.
 *
 * They run the real provider on signed payloads, with test credentials and without a database.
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
  const secretBytes = crypto.randomBytes(32)
  const SECRET = `whsec_${secretBytes.toString('base64')}`
  const PAYLOAD = '{"type":"checkout.updated","data":{"id":"ch_123","status":"succeeded"}}'
  const timestamp = String(Math.floor(Date.now() / 1000))

  function sign(content: string, key = secretBytes): string {
    return crypto
      .createHmac('sha256', key)
      .update(`msg_01abc.${timestamp}.${content}`)
      .digest('base64')
  }

  function verify(content: string, signature: string, secret = SECRET): Promise<boolean> {
    const provider = Object.create(PolarProvider.prototype) as PolarProvider
    return withEnv('POLAR_WEBHOOK_SECRET', secret, async () =>
      provider.verifyWebhookSignature(content, signature)
    )
  }

  test('returns true for valid Standard Webhooks signature', async ({ assert }) => {
    assert.isTrue(await verify(PAYLOAD, `msg_01abc|${timestamp}|v1,${sign(PAYLOAD)}`))
  })

  test('returns false when signature was computed with a different secret', async ({ assert }) => {
    const wrong = sign(PAYLOAD, crypto.randomBytes(32))
    assert.isFalse(await verify(PAYLOAD, `msg_01abc|${timestamp}|v1,${wrong}`))
  })

  test('returns false when payload has been tampered with', async ({ assert }) => {
    const tampered = PAYLOAD.replace('ch_123', 'ch_999')
    assert.isFalse(await verify(tampered, `msg_01abc|${timestamp}|v1,${sign(PAYLOAD)}`))
  })

  test('returns false when pipe-delimited signature has wrong number of parts', async ({
    assert,
  }) => {
    const signature = `v1,${sign(PAYLOAD)}`
    const invalid = [
      signature,
      `${timestamp}|${signature}`,
      `msg_01abc|${timestamp}|${signature}|x`,
    ]
    for (const value of [...invalid, `|${timestamp}|${signature}`, `msg_01abc||${signature}`]) {
      assert.isFalse(await verify(PAYLOAD, value))
    }
  })

  test('returns false when signature version is not v1', async ({ assert }) => {
    assert.isFalse(await verify(PAYLOAD, `msg_01abc|${timestamp}|v2,${sign(PAYLOAD)}`))
  })

  test('handles secret without whsec_ prefix', async ({ assert }) => {
    const signature = `msg_01abc|${timestamp}|v1,${sign(PAYLOAD)}`
    assert.isTrue(await verify(PAYLOAD, signature, secretBytes.toString('base64')))
  })

  test('supports multiple space-separated signature versions', async ({ assert }) => {
    const signature = `msg_01abc|${timestamp}|v1,wrongBase64Hash v1,${sign(PAYLOAD)}`
    assert.isTrue(await verify(PAYLOAD, signature))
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

test.group('Polar Provider - Webhook Payload Parsing', (group) => {
  const input = {
    subscriptionId: 'sub_01def',
    priceId: 'price_01ghi',
    tenantId: 42,
    status: 'active',
    periodEnd: DateTime.utc(2026, 4, 1),
    at: DateTime.utc(2026, 3, 1),
    customerId: 'cust_01xyz',
  }

  let restoreEnv: () => void = () => {}

  group.each.setup(() => {
    restoreEnv = useProviderEnv()
  })
  group.each.teardown(() => {
    sinon.restore()
    restoreEnv()
  })

  test('takes the tenant, customer, subscription and price from the checkout', async ({
    assert,
  }) => {
    const recording = recordWebhooks()
    const driver = DRIVERS.polar()

    await driver.deliver(driver.started(input))

    assert.containSubset(recording.created, [{ tenantId: 42, providerSubscriptionId: 'sub_01def' }])
    assert.include(recording.steps, 'customer cust_01xyz of 42 at polar')
    assert.deepEqual(recording.prices, ['price_01ghi'])
  })

  test('uses webhook-id as idempotency key', async ({ assert }) => {
    const recording = recordWebhooks()
    const payload = polarEvent('product.created', input.at, { id: 'prod_1' })

    await DRIVERS.polar().deliver(payload)

    // The driver derives the webhook-id header from the payload
    const webhookId = `msg_${crypto.createHash('sha256').update(payload).digest('hex')}`
    assert.equal(recording.claims[0].eventId, webhookId)
  })

  test('a succeeded checkout without tenant is refused', async ({ assert }) => {
    recordWebhooks()
    const checkout = { ...polarCheckout(input, 'succeeded'), metadata: undefined }

    await assert.rejects(
      () => DRIVERS.polar().deliver(polarEvent('checkout.updated', input.at, checkout)),
      'Missing tenant_id in checkout metadata'
    )
  })

  test('ignores a checkout with non-succeeded status', async ({ assert }) => {
    const recording = recordWebhooks()

    await DRIVERS.polar().deliver(
      polarEvent('checkout.updated', input.at, polarCheckout(input, 'confirmed'))
    )

    assert.deepEqual(recording.steps, ['commit'])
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

  test('reads the price of an updated subscription to detect a plan change', async ({ assert }) => {
    const recording = recordWebhooks((calls) =>
      localSubscription(calls, { tenantId: 42, tierId: 1, status: 'active', expiresAt: null })
    )
    const driver = DRIVERS.polar()

    await driver.deliver(driver.updated(input))

    assert.deepEqual(recording.prices, ['price_01ghi'])
    assert.equal(recording.hooks[0].payload.tierId, LOCAL_TIER_ID)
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
    const restoreEnv = useProviderEnv()
    try {
      assert.equal(new PolarProvider().name, 'polar')
    } finally {
      restoreEnv()
    }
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
