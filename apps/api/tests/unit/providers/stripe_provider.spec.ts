import { test } from '@japa/runner'
import Stripe from 'stripe'
import StripeProvider from '#services/providers/stripe_provider'
import { mapProviderStatus } from '#services/providers/subscription_webhook_sync'

test.group('Stripe Provider - subscriptions', () => {
  test('cancels at the end of the paid period instead of immediately', async ({ assert }) => {
    const client = new Stripe('sk_test_placeholder')
    const updates: unknown[][] = []
    client.subscriptions.update = (async (...args: unknown[]) => {
      updates.push(args)
    }) as unknown as typeof client.subscriptions.update
    const provider: StripeProvider = Object.assign(Object.create(StripeProvider.prototype), {
      name: 'stripe',
      stripe: client,
    })

    await provider.cancelSubscription('sub_1')

    assert.deepEqual(updates, [['sub_1', { cancel_at_period_end: true }]])
  })

  test('reports ended and non-renewing subscriptions as cancelled', async ({ assert }) => {
    const client = new Stripe('sk_test_placeholder')
    const provider: StripeProvider = Object.assign(Object.create(StripeProvider.prototype), {
      name: 'stripe',
      stripe: client,
    })
    const periodEnd = 1_800_000_000
    const isCancelled = (
      status: string,
      atPeriodEnd: boolean,
      cancelAt: number | null = null
    ): Promise<boolean> => {
      client.subscriptions.retrieve = (async () => ({
        status,
        cancel_at_period_end: atPeriodEnd,
        cancel_at: cancelAt,
        items: { data: [{ current_period_end: periodEnd }] },
      })) as unknown as typeof client.subscriptions.retrieve
      return provider.isSubscriptionCancelled('sub_1')
    }

    assert.isTrue(await isCancelled('canceled', false))
    assert.isTrue(await isCancelled('active', true))
    assert.isTrue(await isCancelled('active', false, periodEnd))
    assert.isFalse(await isCancelled('active', false, periodEnd + 1))
    assert.isFalse(await isCancelled('active', false))
  })

  test('maps {providerStatus} to {expected}')
    .with([
      { providerStatus: 'active', expected: 'active' },
      { providerStatus: 'trialing', expected: 'active' },
      { providerStatus: 'past_due', expected: 'active' },
      { providerStatus: 'canceled', expected: 'cancelled' },
      { providerStatus: 'unpaid', expected: 'expired' },
      { providerStatus: 'incomplete', expected: 'expired' },
      { providerStatus: 'incomplete_expired', expected: 'expired' },
      { providerStatus: 'paused', expected: 'expired' },
      { providerStatus: 'unknown_status', expected: 'expired' },
    ])
    .run(({ assert }, { providerStatus, expected }) => {
      assert.equal(mapProviderStatus('stripe', providerStatus), expected)
    })
})
