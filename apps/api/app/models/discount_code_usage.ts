import { DateTime } from 'luxon'
import { column, belongsTo } from '@adonisjs/lucid/orm'
import BaseModel from '#models/base_model'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import DiscountCode from '#models/discount_code'
import User from '#models/user'
import Tenant from '#models/tenant'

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
  declare userId: number | null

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
   * Record that a paid checkout used a discount code. The limits of the code are checked when the
   * checkout starts, not here: the customer already paid the discounted price.
   *
   * @param values.tenantId - Which tenant used the discount (billing context)
   * @param values.userId - Who started the checkout (audit trail)
   * @param trx - Transaction with RLS context
   * @returns null when the discount code no longer exists
   */
  static async recordUsage(
    values: {
      discountCodeId: number
      tenantId: number
      userId: number | null
      checkoutSessionId: string | null
    },
    trx: TransactionClientContract
  ): Promise<DiscountCodeUsage | null> {
    // Locked so that concurrent payments do not overwrite each other's times_used
    const discountCode = await DiscountCode.query({ client: trx })
      .where('id', values.discountCodeId)
      .forUpdate()
      .first()
    if (!discountCode) return null

    const usage = await this.create({ ...values, usedAt: DateTime.now() }, { client: trx })
    discountCode.timesUsed += 1
    await discountCode.useTransaction(trx).save()
    return usage
  }

  /**
   * Count usages by tenant and discount code (for billing limits)
   */
  static async countByTenantAndCode(tenantId: number, discountCodeId: number): Promise<number> {
    const result = await this.query()
      .where('discountCodeId', discountCodeId)
      .where('tenantId', tenantId)
      .count('* as total')

    return Number(result[0].$extras.total)
  }

  /**
   * @deprecated Use countByTenantAndCode - Tenant is the billing unit
   */
  static async countByUserAndCode(userId: number, discountCodeId: number): Promise<number> {
    const result = await this.query()
      .where('discountCodeId', discountCodeId)
      .where('userId', userId)
      .count('* as total')

    return Number(result[0].$extras.total)
  }
}
