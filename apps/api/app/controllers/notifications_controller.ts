import type { HttpContext } from '@adonisjs/core/http'
import type Notification from '#models/notification'
import {
  notificationService,
  type NotificationLookupScope,
} from '#services/notifications/notification_service'
import { MAX_DATABASE_ID } from '#utils/route_id'

function parsePositiveInteger(value: unknown): number | null {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_DATABASE_ID) {
    return null
  }
  return parsed
}

function parseBooleanQuery(value: unknown): boolean | null {
  if (value === undefined) {
    return false
  }

  if (typeof value === 'boolean') {
    return value
  }

  if (typeof value !== 'string') {
    return null
  }

  const normalized = value.trim().toLowerCase()
  if (normalized === 'true' || normalized === '1') {
    return true
  }
  if (normalized === 'false' || normalized === '0') {
    return false
  }
  return null
}

function serializeNotification(notification: Notification): Record<string, unknown> {
  return {
    id: notification.id,
    tenantId: notification.tenantId,
    recipientId: notification.recipientId,
    pluginId: notification.pluginId,
    type: notification.type,
    title: notification.title,
    body: notification.body,
    url: notification.url,
    meta: notification.meta,
    readAt: notification.readAt?.toISO() ?? null,
    createdAt: notification.createdAt.toISO(),
    updatedAt: notification.updatedAt?.toISO() ?? null,
  }
}

/**
 * The recipient of the request in its tenant, or null once 401 or 403 is sent.
 */
function getRecipientScope({
  response,
  auth,
  tenant,
}: HttpContext): NotificationLookupScope | null {
  if (!auth.user) {
    response.unauthorized({
      error: 'Unauthorized',
      message: 'Authentication required',
    })
    return null
  }

  if (!tenant) {
    response.forbidden({
      error: 'Forbidden',
      message: 'Tenant membership required',
    })
    return null
  }

  return { tenantId: tenant.id, recipientId: auth.user.id }
}

/**
 * The notification id of the route, or null once 400 is sent.
 */
function getNotificationId({ params, response }: HttpContext): number | null {
  const notificationId = parsePositiveInteger(params.id)
  if (notificationId === null) {
    response.badRequest({
      error: 'ValidationError',
      message: 'Notification id must be a positive integer',
    })
  }
  return notificationId
}

/**
 * Core notifications API (tenant-scoped).
 */
export default class NotificationsController {
  /**
   * GET /api/v1/notifications
   */
  async index(ctx: HttpContext): Promise<void> {
    const { request, response, tenantDb } = ctx
    const scope = getRecipientScope(ctx)
    if (!scope) {
      return
    }

    const unreadOnly = parseBooleanQuery(request.input('unreadOnly'))
    if (unreadOnly === null) {
      return response.badRequest({
        error: 'ValidationError',
        message: 'unreadOnly must be a boolean',
      })
    }

    const limitInput = request.input('limit')
    const limit = limitInput === undefined ? 50 : parsePositiveInteger(limitInput)
    if (limit === null || limit > 100) {
      return response.badRequest({
        error: 'ValidationError',
        message: 'limit must be an integer between 1 and 100',
      })
    }

    const beforeIdInput = request.input('beforeId')
    let beforeId: number | undefined
    if (beforeIdInput !== undefined) {
      const parsedBeforeId = parsePositiveInteger(beforeIdInput)
      if (parsedBeforeId === null) {
        return response.badRequest({
          error: 'ValidationError',
          message: 'beforeId must be a positive integer',
        })
      }
      beforeId = parsedBeforeId
    }

    const notifications = await notificationService.listForRecipient(
      {
        ...scope,
        unreadOnly,
        limit,
        beforeId,
      },
      tenantDb
    )

    response.json({
      data: notifications.map(serializeNotification),
    })
  }

  /**
   * GET /api/v1/notifications/:id
   */
  async show(ctx: HttpContext): Promise<void> {
    const { response, tenantDb } = ctx
    const scope = getRecipientScope(ctx)
    if (!scope) {
      return
    }

    const notificationId = getNotificationId(ctx)
    if (notificationId === null) {
      return
    }

    const notification = await notificationService.findForRecipient(notificationId, scope, tenantDb)

    if (!notification) {
      return response.notFound({
        error: 'NotFound',
        message: 'Notification not found',
      })
    }

    response.json({
      data: serializeNotification(notification),
    })
  }

  /**
   * POST /api/v1/notifications/:id/read
   */
  async markRead(ctx: HttpContext): Promise<void> {
    const { response, tenantDb } = ctx
    const scope = getRecipientScope(ctx)
    if (!scope) {
      return
    }

    const notificationId = getNotificationId(ctx)
    if (notificationId === null) {
      return
    }

    const notification = await notificationService.markAsRead(notificationId, scope, tenantDb)

    if (!notification) {
      return response.notFound({
        error: 'NotFound',
        message: 'Notification not found',
      })
    }

    response.json({
      data: serializeNotification(notification),
      message: 'Notification marked as read',
    })
  }

  /**
   * POST /api/v1/notifications/read-all
   */
  async markAllRead(ctx: HttpContext): Promise<void> {
    const { response, tenantDb } = ctx
    const scope = getRecipientScope(ctx)
    if (!scope) {
      return
    }

    const updatedCount = await notificationService.markAllAsRead(scope, tenantDb)

    response.json({
      data: { updatedCount },
      message: 'Notifications marked as read',
    })
  }

  /**
   * GET /api/v1/notifications/unread-count
   */
  async unreadCount(ctx: HttpContext): Promise<void> {
    const { response, tenantDb } = ctx
    const scope = getRecipientScope(ctx)
    if (!scope) {
      return
    }

    const unreadCount = await notificationService.countUnreadForRecipient(scope, tenantDb)

    response.json({
      data: { unreadCount },
    })
  }
}
