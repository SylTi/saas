import Coupon from '#models/coupon'
import Tenant from '#models/tenant'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

export interface RedeemCouponResult {
  success: boolean
  creditAmount: number
  currency: string
  newBalance: number
  message?: string
}

/** One answer for every unusable code, so that codes cannot be probed */
const INVALID_COUPON_MESSAGE = 'This coupon code is not valid'

function refuse(currency: string, message = INVALID_COUPON_MESSAGE): RedeemCouponResult {
  return { success: false, creditAmount: 0, currency, newBalance: 0, message }
}

export default class CouponService {
  /**
   * Redeem a coupon for a tenant (tenant is the billing unit)
   * Uses transaction with row locking to prevent double-spending race conditions.
   *
   * NOTE: Caller is responsible for verifying user has permission (admin role).
   * This is enforced by tenant middleware at controller level.
   *
   * @param code - Coupon code
   * @param tenantId - Which tenant receives the credit (billing context)
   * @param userId - Who is performing the redemption (audit trail)
   * @param trx - Transaction with RLS context
   */
  async redeemCouponForTenant(
    code: string,
    tenantId: number,
    userId: number,
    trx: TransactionClientContract
  ): Promise<RedeemCouponResult> {
    // Pre-flight checks (without locking - fast fail for invalid requests)
    const coupon = await Coupon.query({ client: trx }).where('code', code.toUpperCase()).first()

    // Quick check before expensive transaction (actual check happens inside transaction)
    if (!coupon?.isRedeemable()) {
      return refuse(coupon?.currency ?? 'usd')
    }

    const tenant = await Tenant.query({ client: trx }).where('id', tenantId).first()
    if (!tenant) {
      return refuse(coupon.currency, 'Tenant not found')
    }

    // Redeem the coupon with transaction + row locking (prevents race conditions)
    // The actual redeemable check is done again inside the transaction with a lock
    try {
      const newBalance = await coupon.redeemForTenant(tenantId, userId, trx)

      return {
        success: true,
        creditAmount: coupon.creditAmount,
        currency: coupon.currency,
        newBalance,
      }
    } catch (error) {
      // Handle race condition where coupon was redeemed between pre-check and transaction
      if (error instanceof Error && error.message === 'Coupon is not redeemable') {
        return refuse(coupon.currency)
      }
      throw error
    }
  }

  /**
   * Get tenant's credit balance
   */
  async getTenantBalance(tenantId: number): Promise<{ balance: number; currency: string }> {
    const tenant = await Tenant.findOrFail(tenantId)
    return tenant.getBalance()
  }
}
