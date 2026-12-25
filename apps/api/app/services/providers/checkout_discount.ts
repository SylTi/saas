import logger from '@adonisjs/core/services/logger'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import DiscountCodeUsage from '#models/discount_code_usage'
import User from '#models/user'
import { BillingRequestError } from '#exceptions/billing_request_error'

/**
 * Discount codes travel through the provider checkout as metadata, so that their use is recorded
 * when the payment is confirmed and not when a checkout is merely opened.
 */

/** A discount code used in a completed checkout */
export interface DiscountRedemption {
  discountCodeId: number
  userId: number | null
  checkoutSessionId: string | null
}

export function buildDiscountMetadata(
  discountCodeId: number,
  userId: number
): Record<string, string> {
  return { discount_code_id: String(discountCodeId), discount_used_by: String(userId) }
}

/** Read the discount from the metadata echoed back by a provider webhook */
export function readDiscountRedemption(
  metadata: unknown,
  checkoutSessionId: string | null
): DiscountRedemption | null {
  const values = (metadata ?? {}) as Record<string, unknown>
  const discountCodeId = Number(values.discount_code_id)
  if (!Number.isInteger(discountCodeId) || discountCodeId <= 0) return null
  return { discountCodeId, userId: Number(values.discount_used_by) || null, checkoutSessionId }
}

/**
 * Record the use of a discount code by a paid subscription. The customer has paid by now, so a
 * discount code or user that was deleted in the meantime must not stop the subscription.
 */
export async function recordDiscountRedemption(
  redemption: DiscountRedemption,
  tenantId: number,
  trx: TransactionClientContract
): Promise<void> {
  const { discountCodeId, checkoutSessionId } = redemption
  const user = redemption.userId
    ? await User.query({ client: trx }).where('id', redemption.userId).first()
    : null
  const usage = await DiscountCodeUsage.recordUsage(
    { discountCodeId, tenantId, userId: user?.id ?? null, checkoutSessionId },
    trx
  )
  if (!usage) {
    logger.warn({ discountCodeId, tenantId }, 'Discount code of a paid checkout no longer exists')
  }
}

/** Refuse a discount that the payment provider cannot apply */
export function discountNotSupported(reason: string): BillingRequestError {
  return new BillingRequestError('DiscountNotSupported', reason)
}
