import { test } from '@japa/runner'
import {
  extractLemonSqueezyPurchase,
  extractPaddlePurchase,
  extractPolarPurchase,
  extractStripePurchase,
} from '#services/plugin_purchases/provider_purchase_extractors'
import { InvalidPurchaseMetadataError } from '#services/plugin_purchases/purchase_metadata'

const PURCHASE_METADATA = { tenant_id: '5', purchase_price_id: '8', purchased_by: '21' }
const EXPECTED_METADATA = { tenantId: 5, purchasablePriceId: 8, purchasedByUserId: 21 }

test.group('Provider purchase extractors - Stripe', () => {
  test('extracts a paid payment-mode checkout session', ({ assert }) => {
    const purchase = extractStripePurchase({
      id: 'cs_test_1',
      mode: 'payment',
      payment_intent: 'pi_test_1',
      payment_status: 'paid',
      amount_total: 1999,
      currency: 'EUR',
      metadata: PURCHASE_METADATA,
    })

    assert.deepEqual(purchase, {
      metadata: EXPECTED_METADATA,
      provider: 'stripe',
      providerPaymentId: 'cs_test_1',
      providerPaymentReference: 'pi_test_1',
      providerPriceId: null,
      amount: 1999,
      currency: 'eur',
      paid: true,
    })
  })

  test('marks async payments as not paid yet', ({ assert }) => {
    const purchase = extractStripePurchase({
      id: 'cs_test_2',
      payment_status: 'unpaid',
      metadata: PURCHASE_METADATA,
    })

    assert.isFalse(purchase?.paid)
  })

  test('reads an expanded PaymentIntent as the payment reference', ({ assert }) => {
    const purchase = extractStripePurchase({
      id: 'cs_test_4',
      payment_status: 'paid',
      payment_intent: { id: 'pi_expanded', object: 'payment_intent' },
      metadata: PURCHASE_METADATA,
    })

    assert.equal(purchase?.providerPaymentReference, 'pi_expanded')
  })

  test('treats fully discounted sessions as paid', ({ assert }) => {
    const purchase = extractStripePurchase({
      id: 'cs_test_3',
      payment_status: 'no_payment_required',
      metadata: PURCHASE_METADATA,
    })

    assert.isTrue(purchase?.paid)
  })

  test('returns null for subscription checkouts', ({ assert }) => {
    assert.isNull(
      extractStripePurchase({
        id: 'cs_sub',
        mode: 'subscription',
        metadata: { tenant_id: '5', tier_id: '2' },
      })
    )
  })

  test('throws when the purchase marker has invalid values', ({ assert }) => {
    assert.throws(
      () => extractStripePurchase({ id: 'cs_bad', metadata: { purchase_price_id: 'x' } }),
      InvalidPurchaseMetadataError
    )
  })

  test('throws when the session has no ID', ({ assert }) => {
    assert.throws(
      () => extractStripePurchase({ payment_status: 'paid', metadata: PURCHASE_METADATA }),
      'Missing payment identifier in stripe purchase webhook'
    )
  })
})

test.group('Provider purchase extractors - Paddle', () => {
  test('extracts a completed one-time transaction', ({ assert }) => {
    const purchase = extractPaddlePurchase({
      id: 'txn_01',
      status: 'completed',
      subscriptionId: null,
      currencyCode: 'USD',
      customData: { ...PURCHASE_METADATA, success_url: 'https://app.test/ok' },
      items: [{ price: { id: 'pri_credits_500' }, quantity: 1 }],
      details: { totals: { total: '1999', grandTotal: '2399' } },
    })

    assert.deepEqual(purchase, {
      metadata: EXPECTED_METADATA,
      provider: 'paddle',
      providerPaymentId: 'txn_01',
      providerPaymentReference: null,
      providerPriceId: 'pri_credits_500',
      amount: 2399,
      currency: 'usd',
      paid: true,
    })
  })

  test('returns null for subscription transactions', ({ assert }) => {
    assert.isNull(
      extractPaddlePurchase({ id: 'txn_sub', customData: { tenant_id: '5', tier_id: '2' } })
    )
  })

  test('reports a missing price and amount as null', ({ assert }) => {
    const purchase = extractPaddlePurchase({
      id: 'txn_02',
      status: 'billed',
      customData: PURCHASE_METADATA,
    })

    assert.isNull(purchase?.providerPriceId)
    assert.isNull(purchase?.amount)
    assert.isFalse(purchase?.paid)
  })
})

test.group('Provider purchase extractors - LemonSqueezy', () => {
  test('extracts a paid single-payment order', ({ assert }) => {
    const purchase = extractLemonSqueezyPurchase({
      meta: { event_name: 'order_created', custom_data: PURCHASE_METADATA },
      data: {
        id: '9001',
        type: 'orders',
        attributes: {
          status: 'paid',
          total: 1999,
          currency: 'USD',
          first_order_item: { variant_id: 4321 },
        },
      },
    })

    assert.deepEqual(purchase, {
      metadata: EXPECTED_METADATA,
      provider: 'lemonsqueezy',
      providerPaymentId: '9001',
      providerPaymentReference: null,
      providerPriceId: '4321',
      amount: 1999,
      currency: 'usd',
      paid: true,
    })
  })

  test('marks pending orders as not paid', ({ assert }) => {
    const purchase = extractLemonSqueezyPurchase({
      meta: { custom_data: PURCHASE_METADATA },
      data: { id: '9002', attributes: { status: 'pending' } },
    })

    assert.isFalse(purchase?.paid)
  })

  test('returns null for subscription orders', ({ assert }) => {
    assert.isNull(
      extractLemonSqueezyPurchase({
        meta: { custom_data: { tenant_id: '5', tier_id: '2' } },
        data: { id: '9003', attributes: {} },
      })
    )
  })
})

test.group('Provider purchase extractors - Polar', () => {
  test('extracts a paid order (snake_case webhook payload)', ({ assert }) => {
    const purchase = extractPolarPurchase({
      id: 'order_1',
      status: 'paid',
      billing_reason: 'purchase',
      product_id: 'prod_credits',
      total_amount: 1999,
      currency: 'usd',
      metadata: PURCHASE_METADATA,
    })

    assert.deepEqual(purchase, {
      metadata: EXPECTED_METADATA,
      provider: 'polar',
      providerPaymentId: 'order_1',
      providerPaymentReference: null,
      providerPriceId: 'prod_credits',
      amount: 1999,
      currency: 'usd',
      paid: true,
    })
  })

  test('accepts camelCase fields and marks pending orders as not paid', ({ assert }) => {
    const purchase = extractPolarPurchase({
      id: 'order_2',
      status: 'pending',
      productId: 'prod_credits',
      totalAmount: 500,
      metadata: PURCHASE_METADATA,
    })

    assert.equal(purchase?.providerPriceId, 'prod_credits')
    assert.equal(purchase?.amount, 500)
    assert.isFalse(purchase?.paid)
  })

  test('returns null for subscription orders', ({ assert }) => {
    assert.isNull(extractPolarPurchase({ id: 'order_sub', subscription_id: 'sub_1', metadata: {} }))
  })
})
