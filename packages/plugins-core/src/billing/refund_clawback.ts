import type { PluginPurchaseRefundDTO } from '../types/server.js'

/**
 * Share of `grantedUnits` covered by `refundedAmount`, rounded to the nearest
 * unit and capped at `grantedUnits`. An unknown or zero purchase amount means
 * any refund covers everything.
 */
function refundedShare(grantedUnits: number, total: number | null, refundedAmount: number): number {
  if (refundedAmount <= 0) {
    return 0
  }
  if (total === null || total <= 0) {
    return grantedUnits
  }
  const share = Math.round((grantedUnits * Math.min(refundedAmount, total)) / total)
  return Math.min(grantedUnits, share)
}

/**
 * Units (credits, seats...) to take back for one refund of a purchase that
 * granted `grantedUnits`.
 *
 * Proportional to the refunded amount, and consistent across partial refunds:
 * the units taken back over every refund of a purchase add up to the share of
 * the cumulative refunded amount, and a full refund always takes back all of
 * `grantedUnits`.
 */
export function computeRefundClawback(
  grantedUnits: number,
  refund: Pick<PluginPurchaseRefundDTO, 'amount' | 'fullyRefunded' | 'purchase'>
): number {
  if (!Number.isSafeInteger(grantedUnits) || grantedUnits < 0) {
    throw new RangeError('grantedUnits must be a non-negative integer')
  }

  const total = refund.purchase.amount
  const refundedAfter = refund.purchase.refundedAmount
  const refundedBefore = Math.max(0, refundedAfter - refund.amount)

  const after = refund.fullyRefunded
    ? grantedUnits
    : refundedShare(grantedUnits, total, refundedAfter)
  const before = refundedShare(grantedUnits, total, refundedBefore)

  return Math.max(0, after - before)
}
