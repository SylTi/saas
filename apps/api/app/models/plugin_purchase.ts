import { DateTime } from 'luxon'
import { column } from '@adonisjs/lucid/orm'
import type { PluginPurchaseDTO } from '@saas/plugins-core'
import BaseModel from '#models/base_model'

/**
 * Completed one-off plugin purchase (tenant-scoped, RLS).
 */
export default class PluginPurchase extends BaseModel {
  static table = 'plugin_purchases'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare tenantId: number

  @column()
  declare pluginId: string

  @column()
  declare sku: string

  @column()
  declare purchasablePriceId: number | null

  @column()
  declare provider: string

  @column()
  declare providerPaymentId: string

  /** Secondary provider ID carried by refund events (Stripe PaymentIntent) */
  @column()
  declare providerPaymentReference: string | null

  @column()
  declare amount: number | null

  @column()
  declare currency: string | null

  @column()
  declare purchasedByUserId: number | null

  @column.dateTime()
  declare completedAt: DateTime

  @column()
  declare refundedAmount: number

  @column.dateTime()
  declare refundedAt: DateTime | null

  /**
   * True once refunds cover the purchase amount. When the provider did not
   * report the amount, any refund counts as a full refund.
   */
  get isFullyRefunded(): boolean {
    if (this.refundedAmount <= 0) {
      return false
    }
    return this.amount === null || this.refundedAmount >= this.amount
  }

  toPluginDTO(): PluginPurchaseDTO {
    return {
      id: this.id,
      tenantId: this.tenantId,
      pluginId: this.pluginId,
      sku: this.sku,
      provider: this.provider,
      providerPaymentId: this.providerPaymentId,
      amount: this.amount,
      currency: this.currency,
      purchasedByUserId: this.purchasedByUserId,
      completedAt: this.completedAt.toISO() ?? new Date().toISOString(),
      refundedAmount: this.refundedAmount,
    }
  }
}
