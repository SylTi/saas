import { DateTime } from 'luxon'
import { column } from '@adonisjs/lucid/orm'
import BaseModel from '#models/base_model'

/**
 * A plugin included in a subscription tier, and so in every tier of a higher level.
 */
export default class SubscriptionTierPlugin extends BaseModel {
  static table = 'subscription_tier_plugins'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare tierId: number

  @column()
  declare pluginId: string

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime
}
