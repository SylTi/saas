import { isPurchaseMetadata } from '#services/plugin_purchases/purchase_metadata'
import {
  asRecord,
  readAmount,
  readId,
  readString,
} from '#services/plugin_purchases/payload_readers'

/**
 * Provider-neutral view of a refund event for a one-off plugin purchase.
 *
 * Providers report refunds two ways:
 * - `increment`: the amount of this refund (Paddle adjustments).
 * - `cumulative`: the total refunded so far on the payment (Stripe charge,
 *   LemonSqueezy order, Polar order). The refund amount is the difference
 *   with what was already recorded.
 *
 * Extractors are pure and return null when the event is not a refund of a
 * plugin purchase, so the provider falls through to its own handling.
 */
export type ProviderRefund = {
  provider: string
  /** Which purchase column `paymentKey` matches */
  lookup: 'providerPaymentId' | 'providerPaymentReference'
  paymentKey: string
  /** Idempotency key of this refund */
  providerRefundId: string
  /**
   * True when the payload itself marks a plugin purchase (checkout metadata).
   * False when the event covers any payment and is only matched against
   * recorded purchases (Stripe charges, Paddle adjustments).
   */
  markedAsPurchase: boolean
  refunded: { kind: 'increment'; amount: number } | { kind: 'cumulative'; total: number }
}

function required<T>(provider: string, field: string, value: T | null): T {
  if (value === null) {
    throw new Error(`Missing ${field} in ${provider} refund webhook`)
  }
  return value
}

/**
 * Cumulative refunds share one provider object; the total makes each step unique.
 */
function cumulativeRefundId(objectId: string, total: number): string {
  return `${objectId}:refunded:${total}`
}

/**
 * Stripe `charge.refunded`. Charges do not carry the checkout session, so the
 * purchase is matched on its PaymentIntent. Returns null for charges without
 * one (they cannot belong to a plugin purchase).
 */
export function extractStripeRefund(charge: unknown): ProviderRefund | null {
  const data = asRecord(charge)
  const paymentIntentId = readId(data, 'payment_intent')
  if (!data || !paymentIntentId) return null

  const chargeId = required('stripe', 'charge id', readString(data, 'id'))
  const total = required('stripe', 'amount_refunded', readAmount(data, 'amount_refunded'))

  return {
    provider: 'stripe',
    markedAsPurchase: false,
    lookup: 'providerPaymentReference',
    paymentKey: paymentIntentId,
    providerRefundId: cumulativeRefundId(chargeId, total),
    refunded: { kind: 'cumulative', total: total },
  }
}

/**
 * Paddle `adjustment.created` / `adjustment.updated` (SDK-unmarshalled,
 * camelCase). Only approved refunds count; pending, rejected and non-refund
 * adjustments (credits, chargebacks) return null.
 */
export function extractPaddleRefund(adjustment: unknown): ProviderRefund | null {
  const data = asRecord(adjustment)
  if (!data) return null
  if (readString(data, 'action') !== 'refund' || readString(data, 'status') !== 'approved') {
    return null
  }

  const adjustmentId = required('paddle', 'adjustment id', readString(data, 'id'))
  const transactionId = required(
    'paddle',
    'transaction id',
    readString(data, 'transactionId', 'transaction_id')
  )
  const amount = required('paddle', 'totals.total', readAmount(asRecord(data.totals), 'total'))

  return {
    provider: 'paddle',
    markedAsPurchase: false,
    lookup: 'providerPaymentId',
    paymentKey: transactionId,
    providerRefundId: adjustmentId,
    refunded: { kind: 'increment', amount: amount },
  }
}

/**
 * LemonSqueezy `order_refunded`. Fires for full and partial refunds with the
 * order's cumulative `refunded_amount`.
 */
export function extractLemonSqueezyRefund(body: unknown): ProviderRefund | null {
  const payload = asRecord(body)
  const customData = asRecord(payload?.meta)?.custom_data
  if (!payload || !isPurchaseMetadata(customData)) return null

  const data = asRecord(payload.data)
  const orderId = required('lemonsqueezy', 'order id', readString(data, 'id'))
  const total = required(
    'lemonsqueezy',
    'refunded_amount',
    readAmount(asRecord(data?.attributes), 'refunded_amount')
  )

  return {
    provider: 'lemonsqueezy',
    markedAsPurchase: true,
    lookup: 'providerPaymentId',
    paymentKey: orderId,
    providerRefundId: cumulativeRefundId(orderId, total),
    refunded: { kind: 'cumulative', total: total },
  }
}

/**
 * Polar `order.refunded`. Polar reports the refunded amount and the refunded
 * tax separately; both count, to match the purchase `total_amount`.
 */
export function extractPolarRefund(order: unknown): ProviderRefund | null {
  const data = asRecord(order)
  if (!data || !isPurchaseMetadata(data.metadata)) return null

  const orderId = required('polar', 'order id', readString(data, 'id'))
  const refunded = required(
    'polar',
    'refunded_amount',
    readAmount(data, 'refunded_amount', 'refundedAmount')
  )
  const refundedTax = readAmount(data, 'refunded_tax_amount', 'refundedTaxAmount') ?? 0
  const total = refunded + refundedTax

  return {
    provider: 'polar',
    markedAsPurchase: true,
    lookup: 'providerPaymentId',
    paymentKey: orderId,
    providerRefundId: cumulativeRefundId(orderId, total),
    refunded: { kind: 'cumulative', total },
  }
}
