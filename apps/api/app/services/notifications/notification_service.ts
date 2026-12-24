import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DateTime } from 'luxon'
import { FILTER_HOOKS, hookRegistry, type NotificationDeliveryRequest } from '@saas/plugins-core'
import Notification from '#models/notification'
import { runOnTenantTransaction } from '#utils/rls_transaction'

export type CoreNotificationPayload = {
  tenantId: number
  recipientId: number
  type: string
  title: string
  body?: string
  url?: string
  meta?: Record<string, unknown>
  pluginId?: string | null
}

export type ListRecipientNotificationsOptions = {
  tenantId: number
  recipientId: number
  unreadOnly?: boolean
  limit?: number
  beforeId?: number
}

export type NotificationLookupScope = {
  tenantId: number
  recipientId: number
}

const DELIVER_HOOK = FILTER_HOOKS['notification:deliver']

export default class NotificationService {
  /**
   * The only place where a notification is created.
   *
   * @returns null when a plugin of the tenant suppressed it
   */
  async send(
    payload: CoreNotificationPayload,
    client: TransactionClientContract
  ): Promise<Notification | null> {
    if (!hookRegistry.hasFilter(DELIVER_HOOK)) {
      return this.create(payload, client)
    }

    // One savepoint for the decision and the row: notifications sent in parallel wait for each
    // other, so the rollback of a failing listener cannot take another notification with it
    return client.transaction(async (trx) =>
      (await this.isDeliverable(payload, trx)) ? this.create(payload, trx) : null
    )
  }

  /**
   * Ask the plugins enabled for the tenant. A listener that fails, or does not answer with a
   * boolean, is logged and ignored.
   */
  private async isDeliverable(
    { tenantId, recipientId, type }: CoreNotificationPayload,
    tenantDb: TransactionClientContract
  ): Promise<boolean> {
    const request: NotificationDeliveryRequest = { tenantId, recipientId, type }
    return runOnTenantTransaction(tenantDb, tenantId, () =>
      hookRegistry.applyValidatedFilters<boolean>(
        DELIVER_HOOK,
        true,
        { clone: (deliver) => deliver, isValid: (value) => typeof value === 'boolean' },
        request
      )
    )
  }

  private async create(
    payload: CoreNotificationPayload,
    client: TransactionClientContract
  ): Promise<Notification> {
    return Notification.create(
      {
        tenantId: payload.tenantId,
        recipientId: payload.recipientId,
        pluginId: payload.pluginId ?? null,
        type: payload.type,
        title: payload.title,
        body: payload.body ?? null,
        url: payload.url ?? null,
        meta: payload.meta ?? null,
        readAt: null,
      },
      { client }
    )
  }

  async sendBatch(
    payloads: CoreNotificationPayload[],
    client: TransactionClientContract
  ): Promise<Array<Notification | null>> {
    const notifications: Array<Notification | null> = []
    for (const payload of payloads) {
      notifications.push(await this.send(payload, client))
    }
    return notifications
  }

  async listForRecipient(
    options: ListRecipientNotificationsOptions,
    client?: TransactionClientContract
  ): Promise<Notification[]> {
    const limit = options.limit ?? 50

    const query = client ? Notification.query({ client }) : Notification.query()
    query
      .where('tenantId', options.tenantId)
      .where('recipientId', options.recipientId)
      .orderBy('id', 'desc')
      .limit(limit)

    if (options.unreadOnly) {
      query.whereNull('readAt')
    }

    if (options.beforeId !== undefined) {
      query.where('id', '<', options.beforeId)
    }

    return query
  }

  async findForRecipient(
    notificationId: number,
    scope: NotificationLookupScope,
    client?: TransactionClientContract
  ): Promise<Notification | null> {
    const query = client ? Notification.query({ client }) : Notification.query()
    return query
      .where('id', notificationId)
      .where('tenantId', scope.tenantId)
      .where('recipientId', scope.recipientId)
      .first()
  }

  async markAsRead(
    notificationId: number,
    scope: NotificationLookupScope,
    client?: TransactionClientContract
  ): Promise<Notification | null> {
    const notification = await this.findForRecipient(notificationId, scope, client)
    if (!notification) {
      return null
    }

    if (!notification.readAt) {
      notification.readAt = DateTime.utc()
      if (client) {
        notification.useTransaction(client)
      }
      await notification.save()
    }

    return notification
  }

  async countUnreadForRecipient(
    scope: NotificationLookupScope,
    client?: TransactionClientContract
  ): Promise<number> {
    const query = client ? Notification.query({ client }) : Notification.query()
    const result = await query
      .where('tenantId', scope.tenantId)
      .where('recipientId', scope.recipientId)
      .whereNull('readAt')
      .count('* as total')

    return Number(result[0]?.$extras?.total ?? 0)
  }

  async markAllAsRead(
    scope: NotificationLookupScope,
    client?: TransactionClientContract
  ): Promise<number> {
    // Query builder updates bypass the model hooks that bind the request transaction
    const now = DateTime.utc().toJSDate()
    const [updatedCount] = await Notification.query({
      client: client ?? Notification.getRlsTransaction(),
    })
      .where('tenantId', scope.tenantId)
      .where('recipientId', scope.recipientId)
      .whereNull('readAt')
      .update({ readAt: now, updatedAt: now })

    return Number(updatedCount ?? 0)
  }
}

export const notificationService = new NotificationService()
