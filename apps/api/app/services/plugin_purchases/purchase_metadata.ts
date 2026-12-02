/**
 * Checkout metadata that marks a provider checkout as a one-off plugin purchase.
 *
 * The host writes these keys server-side when it creates the checkout; the
 * provider echoes them back in signed webhooks (Stripe `metadata`, Paddle
 * `customData`, LemonSqueezy `meta.custom_data`, Polar `metadata`).
 */
export const PURCHASE_METADATA_KEYS = {
  tenantId: 'tenant_id',
  purchasablePriceId: 'purchase_price_id',
  purchasedBy: 'purchased_by',
} as const

export type PurchaseMetadata = {
  tenantId: number
  purchasablePriceId: number
  purchasedByUserId: number | null
}

export class InvalidPurchaseMetadataError extends Error {
  constructor(message: string) {
    super(`Invalid purchase metadata: ${message}`)
    this.name = 'InvalidPurchaseMetadataError'
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null
  }
  return value as Record<string, unknown>
}

function parsePositiveId(value: unknown): number | null {
  const raw = typeof value === 'number' ? String(value) : value
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    return null
  }
  const parsed = Number(raw)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

/**
 * Build the metadata written on a purchase checkout.
 */
export function buildPurchaseMetadata(input: PurchaseMetadata): Record<string, string> {
  const metadata: Record<string, string> = {
    [PURCHASE_METADATA_KEYS.tenantId]: String(input.tenantId),
    [PURCHASE_METADATA_KEYS.purchasablePriceId]: String(input.purchasablePriceId),
  }
  if (input.purchasedByUserId !== null) {
    metadata[PURCHASE_METADATA_KEYS.purchasedBy] = String(input.purchasedByUserId)
  }
  return metadata
}

/**
 * True when the metadata belongs to a plugin purchase checkout (vs a subscription).
 */
export function isPurchaseMetadata(metadata: unknown): boolean {
  const record = asRecord(metadata)
  return record !== null && record[PURCHASE_METADATA_KEYS.purchasablePriceId] !== undefined
}

/**
 * Parse purchase metadata. Throws when the purchase marker is present but the
 * values are unusable, so the webhook fails loudly and the provider retries.
 */
export function parsePurchaseMetadata(metadata: unknown): PurchaseMetadata {
  const record = asRecord(metadata)
  if (!record) {
    throw new InvalidPurchaseMetadataError('metadata is missing')
  }

  const tenantId = parsePositiveId(record[PURCHASE_METADATA_KEYS.tenantId])
  if (tenantId === null) {
    throw new InvalidPurchaseMetadataError('tenant_id must be a positive integer')
  }

  const purchasablePriceId = parsePositiveId(record[PURCHASE_METADATA_KEYS.purchasablePriceId])
  if (purchasablePriceId === null) {
    throw new InvalidPurchaseMetadataError('purchase_price_id must be a positive integer')
  }

  const rawPurchasedBy = record[PURCHASE_METADATA_KEYS.purchasedBy]
  const purchasedByUserId =
    rawPurchasedBy === undefined || rawPurchasedBy === null ? null : parsePositiveId(rawPurchasedBy)

  return { tenantId, purchasablePriceId, purchasedByUserId }
}
