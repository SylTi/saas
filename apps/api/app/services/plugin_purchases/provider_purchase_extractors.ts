import {
  isPurchaseMetadata,
  parsePurchaseMetadata,
  type PurchaseMetadata,
} from '#services/plugin_purchases/purchase_metadata'
import {
  asRecord,
  readAmount,
  readId,
  readString,
} from '#services/plugin_purchases/payload_readers'

/**
 * Provider-neutral view of a one-off purchase event.
 *
 * Extractors are pure: they only read the (already signature-verified) webhook
 * payload. They return null when the event is not a plugin purchase, so the
 * provider falls through to its subscription handling.
 */
export type ProviderPurchase = {
  metadata: PurchaseMetadata
  provider: string
  /** Stable per payment; idempotency key across retried and sibling events */
  providerPaymentId: string
  /** Secondary ID that refund events reference instead (Stripe PaymentIntent) */
  providerPaymentReference: string | null
  /** Provider price/variant/product from the payload, when the payload carries it */
  providerPriceId: string | null
  amount: number | null
  currency: string | null
  paid: boolean
}

function normalizeCurrency(value: string | null): string | null {
  return value ? value.toLowerCase() : null
}

function requirePaymentId(provider: string, value: string | null): string {
  if (!value) {
    throw new Error(`Missing payment identifier in ${provider} purchase webhook`)
  }
  return value
}

/**
 * Stripe `checkout.session.completed` / `checkout.session.async_payment_succeeded`.
 * The session ID is the payment key (shared by both events).
 */
export function extractStripePurchase(session: unknown): ProviderPurchase | null {
  const data = asRecord(session)
  if (!data || !isPurchaseMetadata(data.metadata)) return null

  const paymentStatus = readString(data, 'payment_status')
  return {
    metadata: parsePurchaseMetadata(data.metadata),
    provider: 'stripe',
    providerPaymentId: requirePaymentId('stripe', readString(data, 'id')),
    providerPaymentReference: readId(data, 'payment_intent'),
    providerPriceId: null,
    amount: readAmount(data, 'amount_total'),
    currency: normalizeCurrency(readString(data, 'currency')),
    paid: paymentStatus === 'paid' || paymentStatus === 'no_payment_required',
  }
}

/**
 * Paddle `transaction.completed` (SDK-unmarshalled, camelCase).
 */
export function extractPaddlePurchase(transaction: unknown): ProviderPurchase | null {
  const data = asRecord(transaction)
  if (!data || !isPurchaseMetadata(data.customData)) return null

  const items = Array.isArray(data.items) ? data.items : []
  const price = asRecord(asRecord(items[0])?.price)
  const totals = asRecord(asRecord(data.details)?.totals)
  const status = readString(data, 'status')

  return {
    metadata: parsePurchaseMetadata(data.customData),
    provider: 'paddle',
    providerPaymentId: requirePaymentId('paddle', readString(data, 'id')),
    providerPaymentReference: null,
    providerPriceId: readString(price, 'id'),
    amount: readAmount(totals, 'grandTotal', 'total'),
    currency: normalizeCurrency(readString(data, 'currencyCode')),
    paid: status === 'completed' || status === 'paid',
  }
}

/**
 * LemonSqueezy `order_created`.
 */
export function extractLemonSqueezyPurchase(body: unknown): ProviderPurchase | null {
  const payload = asRecord(body)
  const customData = asRecord(payload?.meta)?.custom_data
  if (!payload || !isPurchaseMetadata(customData)) return null

  const data = asRecord(payload.data)
  const attributes = asRecord(data?.attributes)
  const firstOrderItem = asRecord(attributes?.first_order_item)

  return {
    metadata: parsePurchaseMetadata(customData),
    provider: 'lemonsqueezy',
    providerPaymentId: requirePaymentId('lemonsqueezy', readString(data, 'id')),
    providerPaymentReference: null,
    providerPriceId:
      readString(firstOrderItem, 'variant_id') ?? readString(attributes, 'variant_id'),
    amount: readAmount(attributes, 'total'),
    currency: normalizeCurrency(readString(attributes, 'currency')),
    paid: readString(attributes, 'status') === 'paid',
  }
}

/**
 * Polar `order.created` / `order.paid` (checkout metadata is copied to the order).
 */
export function extractPolarPurchase(order: unknown): ProviderPurchase | null {
  const data = asRecord(order)
  if (!data || !isPurchaseMetadata(data.metadata)) return null

  return {
    metadata: parsePurchaseMetadata(data.metadata),
    provider: 'polar',
    providerPaymentId: requirePaymentId('polar', readString(data, 'id')),
    providerPaymentReference: null,
    providerPriceId: readString(data, 'product_id', 'productId'),
    amount: readAmount(data, 'total_amount', 'totalAmount', 'amount'),
    currency: normalizeCurrency(readString(data, 'currency')),
    paid: readString(data, 'status') === 'paid',
  }
}
