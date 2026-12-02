import { DateTime } from 'luxon'
import { column } from '@adonisjs/lucid/orm'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import BaseModel from '#models/base_model'

/**
 * Admin-managed provider price for a plugin purchasable SKU.
 *
 * `providerPriceId` is the provider object used at checkout and matched in
 * webhooks: Stripe/Paddle price ID, LemonSqueezy variant ID, Polar product ID.
 */
export default class PluginPurchasablePrice extends BaseModel {
  static table = 'plugin_purchasable_prices'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare pluginId: string

  @column()
  declare sku: string

  @column()
  declare provider: string

  @column()
  declare providerPriceId: string

  @column()
  declare currency: string

  @column()
  declare unitAmount: number

  @column()
  declare isActive: boolean

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null

  /**
   * Active price for a plugin SKU on a provider.
   */
  static async findActive(
    pluginId: string,
    sku: string,
    provider: string
  ): Promise<PluginPurchasablePrice | null> {
    return this.query()
      .where('pluginId', pluginId)
      .where('sku', sku)
      .where('provider', provider)
      .where('isActive', true)
      .first()
  }

  /**
   * All active prices of a plugin on a provider.
   */
  static async listActiveForPlugin(
    pluginId: string,
    provider: string
  ): Promise<PluginPurchasablePrice[]> {
    return this.query()
      .where('pluginId', pluginId)
      .where('provider', provider)
      .where('isActive', true)
      .orderBy('unitAmount', 'asc')
  }

  /**
   * Lookup by ID inside a webhook transaction (global table, no RLS).
   */
  static async findForWebhook(
    id: number,
    trx: TransactionClientContract
  ): Promise<PluginPurchasablePrice | null> {
    return this.query({ client: trx }).where('id', id).first()
  }
}
