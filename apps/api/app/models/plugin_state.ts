import { DateTime } from 'luxon'
import { column, belongsTo } from '@adonisjs/lucid/orm'
import BaseModel from '#models/base_model'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import Tenant from '#models/tenant'

/**
 * Plugin State Model
 *
 * Tracks which plugins are enabled for each tenant.
 * This table uses RLS for tenant isolation.
 */
export default class PluginState extends BaseModel {
  static table = 'plugin_states'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare tenantId: number

  @column()
  declare pluginId: string

  @column()
  declare version: string

  @column()
  declare enabled: boolean

  /**
   * Plugin configuration stored as JSONB.
   * PostgreSQL driver handles object serialization automatically.
   */
  @column()
  declare config: Record<string, unknown> | null

  @column.dateTime()
  declare installedAt: DateTime

  @column.dateTime({ autoUpdate: true })
  declare updatedAt: DateTime

  @belongsTo(() => Tenant)
  declare tenant: BelongsTo<typeof Tenant>
}
