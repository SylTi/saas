import { DateTime } from 'luxon'
import { column, belongsTo } from '@adonisjs/lucid/orm'
import BaseModel from '#models/base_model'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import db from '@adonisjs/lucid/services/db'
import DiscountCode from '#models/discount_code'
import User from '#models/user'
import Tenant from '#models/tenant'
import { DiscountCodeLimitReachedError } from '#exceptions/billing_errors'

export default class DiscountCodeUsage extends BaseModel {
  static table = 'discount_code_usages'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare discountCodeId: number

  // Billing context - which tenant used the discount
  @column()
  declare tenantId: number

  // Audit trail - who performed the action
  @column()
  declare userId: number

  @column.dateTime()
  declare usedAt: DateTime

  @column()
  declare checkoutSessionId: string | null

  @belongsTo(() => DiscountCode)
  declare discountCode: BelongsTo<typeof DiscountCode>

  // Billing context
  @belongsTo(() => Tenant)
  declare tenant: BelongsTo<typeof Tenant>

  // Audit trail
  @belongsTo(() => User)
  declare user: BelongsTo<typeof User>

  /**
   * Record discount code usage atomically with row locking to prevent race conditions.
   * Re-validates limits inside the transaction to ensure strict enforcement.
   *
   * IMPORTANT: The caller must provide a transaction with RLS context set,
   * OR the discount_code_usages and discount_codes tables must allow the operation
   * under the current RLS policy.
   *
   * @param discountCodeId - The discount code that was used
   * @param tenantId - Which tenant used the discount (billing context)
   * @param userId - Who performed the action (audit trail)
   * @param checkoutSessionId - Optional checkout session reference
   * @param existingTrx - Optional existing transaction with RLS context (recommended)
   * @throws {DiscountCodeLimitReachedError} If the discount code has reached its usage limit
   */
  static async recordUsage(
    discountCodeId: number,
    tenantId: number,
    userId: number,
    checkoutSessionId?: string | null,
    existingTrx?: TransactionClientContract
  ): Promise<DiscountCodeUsage> {
    const executeWithTransaction = async (trx: TransactionClientContract) => {
      // Lock the discount code row to prevent race conditions
      const discountCode = await DiscountCode.query({ client: trx })
        .where('id', discountCodeId)
        .forUpdate()
        .firstOrFail()

      // Re-validate global usage limit inside transaction
      if (discountCode.maxUses !== null && discountCode.timesUsed >= discountCode.maxUses) {
        throw new DiscountCodeLimitReachedError(discountCodeId, 'global_limit')
      }

      // Re-validate tenant-specific usage limit inside transaction
      if (discountCode.maxUsesPerTenant !== null) {
        const tenantUsageCount = await this.query({ client: trx })
          .where('discountCodeId', discountCodeId)
          .where('tenantId', tenantId)
          .count('* as total')

        const count = Number(tenantUsageCount[0].$extras.total)
        if (count >= discountCode.maxUsesPerTenant) {
          throw new DiscountCodeLimitReachedError(discountCodeId, 'tenant_limit')
        }
      }

      // Create usage record
      const usage = await this.create(
        {
          discountCodeId,
          tenantId,
          userId,
          usedAt: DateTime.now(),
          checkoutSessionId: checkoutSessionId ?? null,
        },
        { client: trx }
      )

      // Increment times_used counter
      discountCode.timesUsed += 1
      await discountCode.useTransaction(trx).save()

      return usage
    }

    // Use existing transaction if provided, otherwise create a new one
    // WARNING: New transaction won't have RLS context - caller should provide transaction
    if (existingTrx) {
      return executeWithTransaction(existingTrx)
    }
    return db.transaction(executeWithTransaction)
  }
}
