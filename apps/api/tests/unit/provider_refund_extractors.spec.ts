import { test } from '@japa/runner'
import {
  extractLemonSqueezyRefund,
  extractPaddleRefund,
  extractPolarRefund,
  extractStripeRefund,
} from '#services/plugin_purchases/provider_refund_extractors'

const PURCHASE_METADATA = { tenant_id: '5', purchase_price_id: '8', purchased_by: '21' }

test.group('Provider refund extractors - Stripe', () => {
  test('matches a refunded charge to its PaymentIntent with the cumulative total', ({ assert }) => {
    const refund = extractStripeRefund({
      id: 'ch_1',
      object: 'charge',
      payment_intent: 'pi_1',
      amount: 1999,
      amount_refunded: 500,
      refunded: false,
    })

    assert.deepEqual(refund, {
      provider: 'stripe',
      markedAsPurchase: false,
      lookup: 'providerPaymentReference',
      paymentKey: 'pi_1',
      providerRefundId: 'ch_1:refunded:500',
      refunded: { kind: 'cumulative', total: 500 },
    })
  })

  test('reads an expanded PaymentIntent', ({ assert }) => {
    const refund = extractStripeRefund({
      id: 'ch_2',
      payment_intent: { id: 'pi_2' },
      amount_refunded: 1999,
    })

    assert.equal(refund?.paymentKey, 'pi_2')
  })

  test('returns null for charges without a PaymentIntent', ({ assert }) => {
    assert.isNull(extractStripeRefund({ id: 'ch_legacy', amount_refunded: 100 }))
  })

  test('throws when the refunded total is missing', ({ assert }) => {
    assert.throws(
      () => extractStripeRefund({ id: 'ch_3', payment_intent: 'pi_3' }),
      'Missing amount_refunded in stripe refund webhook'
    )
  })
})

test.group('Provider refund extractors - Paddle', () => {
  test('extracts an approved refund adjustment as an increment', ({ assert }) => {
    const refund = extractPaddleRefund({
      id: 'adj_1',
      action: 'refund',
      status: 'approved',
      transactionId: 'txn_1',
      totals: { subtotal: '1000', tax: '200', total: '1200', currencyCode: 'USD' },
    })

    assert.deepEqual(refund, {
      provider: 'paddle',
      markedAsPurchase: false,
      lookup: 'providerPaymentId',
      paymentKey: 'txn_1',
      providerRefundId: 'adj_1',
      refunded: { kind: 'increment', amount: 1200 },
    })
  })

  test('ignores refunds awaiting approval', ({ assert }) => {
    assert.isNull(
      extractPaddleRefund({
        id: 'adj_2',
        action: 'refund',
        status: 'pending_approval',
        transactionId: 'txn_1',
        totals: { total: '1200' },
      })
    )
  })

  test('ignores non-refund adjustments', ({ assert }) => {
    assert.isNull(
      extractPaddleRefund({
        id: 'adj_3',
        action: 'credit',
        status: 'approved',
        transactionId: 'txn_1',
        totals: { total: '1200' },
      })
    )
  })

  test('throws when an approved refund has no transaction', ({ assert }) => {
    assert.throws(
      () =>
        extractPaddleRefund({
          id: 'adj_4',
          action: 'refund',
          status: 'approved',
          totals: { total: '1200' },
        }),
      'Missing transaction id in paddle refund webhook'
    )
  })
})

test.group('Provider refund extractors - LemonSqueezy', () => {
  test('extracts a purchase order refund with the cumulative total', ({ assert }) => {
    const refund = extractLemonSqueezyRefund({
      meta: { event_name: 'order_refunded', custom_data: PURCHASE_METADATA },
      data: { id: '9001', attributes: { refunded: true, refunded_amount: 1999 } },
    })

    assert.deepEqual(refund, {
      provider: 'lemonsqueezy',
      markedAsPurchase: true,
      lookup: 'providerPaymentId',
      paymentKey: '9001',
      providerRefundId: '9001:refunded:1999',
      refunded: { kind: 'cumulative', total: 1999 },
    })
  })

  test('returns null for subscription order refunds', ({ assert }) => {
    assert.isNull(
      extractLemonSqueezyRefund({
        meta: { custom_data: { tenant_id: '5' } },
        data: { id: '9002', attributes: { refunded_amount: 500 } },
      })
    )
  })
})

test.group('Provider refund extractors - Polar', () => {
  test('counts refunded tax with the refunded amount', ({ assert }) => {
    const refund = extractPolarRefund({
      id: 'order_1',
      metadata: PURCHASE_METADATA,
      total_amount: 2400,
      refunded_amount: 1000,
      refunded_tax_amount: 200,
    })

    assert.deepEqual(refund, {
      provider: 'polar',
      markedAsPurchase: true,
      lookup: 'providerPaymentId',
      paymentKey: 'order_1',
      providerRefundId: 'order_1:refunded:1200',
      refunded: { kind: 'cumulative', total: 1200 },
    })
  })

  test('accepts camelCase fields without tax', ({ assert }) => {
    const refund = extractPolarRefund({
      id: 'order_2',
      metadata: PURCHASE_METADATA,
      refundedAmount: 700,
    })

    assert.deepEqual(refund?.refunded, { kind: 'cumulative', total: 700 })
  })

  test('returns null for subscription orders', ({ assert }) => {
    assert.isNull(extractPolarRefund({ id: 'order_3', metadata: {}, refunded_amount: 100 }))
  })
})
