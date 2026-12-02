import { DateTime } from 'luxon'
import { column } from '@adonisjs/lucid/orm'
import type { PluginPurchaseRefundDTO } from '@saas/plugins-core'
import BaseModel from '#models/base_model'
import type PluginPurchase from '#models/plugin_purchase'

/**
 * One provider refund of a plugin purchase (tenant-scoped, RLS).
 */
export default class PluginPurchaseRefund extends BaseModel {
  static table = 'plugin_purchase_refunds'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare tenantId: number

  @column()
  declare pluginPurchaseId: number

  @column()
  declare provider: string

  @column()
  declare providerRefundId: string

  @column()
  declare amount: number

  @column.dateTime()
  declare refundedAt: DateTime

  toPluginDTO(purchase: PluginPurchase): PluginPurchaseRefundDTO {
    return {
      id: this.id,
      purchase: purchase.toPluginDTO(),
      providerRefundId: this.providerRefundId,
      amount: this.amount,
      fullyRefunded: purchase.isFullyRefunded,
      refundedAt: this.refundedAt.toISO() ?? new Date().toISOString(),
    }
  }
}
