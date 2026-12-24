import { DateTime } from 'luxon'
import { column } from '@adonisjs/lucid/orm'
import BaseModel from '#models/base_model'

export default class ProcessedWebhookEvent extends BaseModel {
  static table = 'processed_webhook_events'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare eventId: string

  @column()
  declare provider: string

  @column()
  declare eventType: string | null

  @column.dateTime()
  declare processedAt: DateTime

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  /**
   * Check if an event has already been processed
   */
  static async hasBeenProcessed(eventId: string, provider: string): Promise<boolean> {
    const event = await this.query().where('eventId', eventId).where('provider', provider).first()
    return event !== null
  }
}
