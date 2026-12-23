import { DateTime } from 'luxon'
import { column } from '@adonisjs/lucid/orm'
import type { PaymentProviderName } from '@saas/shared'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import BaseModel from '#models/base_model'

export interface WebhookEventClaim {
  provider: PaymentProviderName
  eventId: string
  eventType: string
  /** Provider ID of the subscription the event is about */
  subjectId?: string | null
  /** When the reported state was true at the provider; null when it cannot be used for ordering */
  occurredAt?: DateTime | null
}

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

  @column()
  declare subjectId: string | null

  @column.dateTime()
  declare occurredAt: DateTime | null

  @column.dateTime()
  declare processedAt: DateTime

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  /**
   * Claim an event inside the transaction that applies it. Returns false when the event was
   * already processed. A concurrent delivery of the same event waits here until the first one
   * commits (then loses the claim) or rolls back (then takes it over).
   */
  static async claim(event: WebhookEventClaim, trx: TransactionClientContract): Promise<boolean> {
    const now = DateTime.now().toJSDate()
    const claimed = await trx
      .insertQuery()
      .table(this.table)
      .insert({
        event_id: event.eventId,
        provider: event.provider,
        event_type: event.eventType,
        subject_id: event.subjectId ?? null,
        occurred_at: event.occurredAt?.toJSDate() ?? null,
        processed_at: now,
        created_at: now,
      })
      .onConflict(['event_id', 'provider'])
      .ignore()
      .returning('id')
    return claimed.length > 0
  }

  /**
   * Whether a later event about the same subscription was already processed. The event that ends
   * a subscription also wins over events of the same instant, because some providers only report
   * whole seconds.
   */
  static async isOutdated(
    event: WebhookEventClaim,
    finalEventType: string,
    trx: TransactionClientContract
  ): Promise<boolean> {
    const { subjectId, occurredAt } = event
    if (!subjectId || !occurredAt) return false

    const later = await this.query({ client: trx })
      .where('provider', event.provider)
      .where('subjectId', subjectId)
      .whereNot('eventId', event.eventId)
      .where((query) => {
        query.where('occurredAt', '>', occurredAt.toJSDate()).orWhere((sameInstant) => {
          sameInstant.where('occurredAt', occurredAt.toJSDate()).where('eventType', finalEventType)
        })
      })
      .first()
    return later !== null
  }

  /**
   * Whether an event of this type was already processed for a subscription
   */
  static async hasProcessedType(
    provider: string,
    subjectId: string,
    eventType: string,
    trx: TransactionClientContract
  ): Promise<boolean> {
    const event = await this.query({ client: trx })
      .where('provider', provider)
      .where('subjectId', subjectId)
      .where('eventType', eventType)
      .first()
    return event !== null
  }

  /**
   * Mark an event as processed
   */
  static async markAsProcessed(
    eventId: string,
    provider: string,
    eventType?: string
  ): Promise<ProcessedWebhookEvent> {
    return this.create({
      eventId,
      provider,
      eventType: eventType ?? null,
      processedAt: DateTime.now(),
    })
  }

  /**
   * Clean up old processed events (for maintenance)
   * Removes events older than the specified number of days
   *
   * @deprecated Use SystemOperationService.cleanupOldWebhookEvents() instead.
   *             This method is kept for backwards compatibility but delegates to the service.
   *
   * NOTE: This is a system maintenance operation that runs outside HttpContext.
   * Prefer using the centralized SystemOperationService for privileged operations.
   */
  static async cleanupOldEvents(daysOld: number = 30): Promise<number> {
    // Import inline to avoid circular dependency
    const { systemOps } = await import('#services/system_operation_service')
    return systemOps.cleanupOldWebhookEvents(daysOld)
  }
}
