import { test } from '@japa/runner'
import Stripe from 'stripe'
import StripeProvider, { subscriptionCheckoutParams } from '#services/providers/stripe_provider'
import type Price from '#models/price'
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

test.group('Stripe Provider - subscription checkout params', () => {
  const input = {
    tenant: { tenantId: 7, email: 'owner@example.test' },
    priceId: 3,
    price: { providerPriceId: 'price_1', product: { tierId: 2 } } as unknown as Price,
    successUrl: 'https://app.example.test/success',
    cancelUrl: 'https://app.example.test/cancel',
    metadata: { discount_code_id: '11' },
    clientReferenceId: 'tenant_7',
    customerId: undefined,
    couponId: undefined,
  }
  // The request sent before trials existed
  const withoutTrial = {
    mode: 'subscription',
    payment_method_types: ['card'],
    line_items: [{ price: 'price_1', quantity: 1 }],
    success_url: 'https://app.example.test/success',
    cancel_url: 'https://app.example.test/cancel',
    discounts: undefined,
    client_reference_id: 'tenant_7',
    customer: undefined,
    customer_email: 'owner@example.test',
    metadata: { discount_code_id: '11', tenant_id: '7', tier_id: '2' },
  }

  test('sends the same request as before without a trial', ({ assert }) => {
    const params = subscriptionCheckoutParams(input)

    assert.deepEqual(params, withoutTrial)
    assert.deepEqual(Object.keys(params), Object.keys(withoutTrial))
  })

  test('starts the trial and collects the card up front', ({ assert }) => {
    assert.deepEqual(subscriptionCheckoutParams({ ...input, trialDays: 14 }), {
      ...withoutTrial,
      subscription_data: { trial_period_days: 14 },
      payment_method_collection: 'always',
    })
  })

  test('keeps the coupon and the existing customer with a trial', ({ assert }) => {
    const params = subscriptionCheckoutParams({
      ...input,
      customerId: 'cus_1',
      couponId: 'coupon_1',
      trialDays: 7,
    })

    assert.containSubset(params, {
      customer: 'cus_1',
      customer_email: undefined,
      discounts: [{ coupon: 'coupon_1' }],
      subscription_data: { trial_period_days: 7 },
    })
  })
})
