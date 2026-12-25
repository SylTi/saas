import type { HttpContext as AdonisHttpContext } from '@adonisjs/core/http'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type {
  NotificationPayload,
  NotificationResult,
  NotificationsFacade,
  PluginHttpContext,
} from '@saas/plugins-core'
import type Notification from '#models/notification'
import TenantMembership from '#models/tenant_membership'
import { auditEventEmitter } from '#services/audit_event_emitter'
import { AUDIT_EVENT_TYPES } from '@saas/shared'
import {
  notificationService,
  type CoreNotificationPayload,
} from '#services/notifications/notification_service'
import { assertFreshContext, requireTenantContext } from './context.js'

type TransactionClient = TransactionClientContract

function ensureNotificationPayload(pluginId: string, payload: NotificationPayload): void {
  if (!payload.type.startsWith(`${pluginId}.`)) {
    throw new Error(`Notification type "${payload.type}" must be prefixed with "${pluginId}."`)
  }
  if (payload.title.length > 200) {
    throw new Error('Notification title exceeds 200 characters')
  }
  if (payload.body && payload.body.length > 1000) {
    throw new Error('Notification body exceeds 1000 characters')
  }
  // "//host" and "/\host" are absolute for browsers, which also drop tabs and newlines
  if (payload.url && !/^\/(?![\\/])[^\t\n\r]*$/.test(payload.url)) {
    throw new Error('Notification url must be a relative path starting with "/"')
  }
  if (payload.meta) {
    const size = Buffer.byteLength(JSON.stringify(payload.meta), 'utf8')
    if (size > 4096) {
      throw new Error('Notification meta exceeds 4KB')
    }
  }
}

function toNotificationInput(
  pluginId: string,
  tenantId: number,
  notification: NotificationPayload
): CoreNotificationPayload {
  return {
    tenantId,
    recipientId: notification.recipientId,
    type: notification.type,
    title: notification.title,
    body: notification.body,
    url: notification.url,
    meta: notification.meta,
    pluginId,
  }
}

function toResult(notification: Notification | null): NotificationResult {
  return { status: notification ? 'delivered' : 'suppressed' }
}

export function createNotificationsFacade(
  pluginId: string,
  boundContext: PluginHttpContext
): NotificationsFacade {
  return {
    async send(notification: NotificationPayload): Promise<NotificationResult> {
      assertFreshContext(pluginId, boundContext)
      ensureNotificationPayload(pluginId, notification)

      const tenantContext = requireTenantContext(boundContext)

      const recipientMembership = await TenantMembership.query({
        client: tenantContext.tenantDb as AdonisHttpContext['tenantDb'],
      })
        .where('tenant_id', tenantContext.tenantId)
        .where('user_id', notification.recipientId)
        .first()
      if (!recipientMembership) {
        throw new Error('Notification recipient must be a tenant member')
      }

      const result = toResult(
        await notificationService.send(
          toNotificationInput(pluginId, tenantContext.tenantId, notification),
          tenantContext.tenantDb as TransactionClient
        )
      )
      if (result.status === 'suppressed') {
        return result
      }

      await auditEventEmitter.emit({
        tenantId: tenantContext.tenantId,
        type: AUDIT_EVENT_TYPES.PLUGIN_CUSTOM,
        actor: { type: 'plugin', id: pluginId },
        resource: { type: 'notification', id: notification.recipientId },
        meta: {
          event: 'plugin.notification.sent',
          notificationType: notification.type,
        },
      })
      return result
    },

    async sendBatch(notifications: NotificationPayload[]): Promise<NotificationResult[]> {
      assertFreshContext(pluginId, boundContext)

      if (notifications.length > 100) {
        throw new Error('sendBatch accepts at most 100 notifications per call')
      }

      for (const notification of notifications) {
        ensureNotificationPayload(pluginId, notification)
      }

      const tenantContext = requireTenantContext(boundContext)

      const recipientIds = Array.from(new Set(notifications.map((n) => n.recipientId)))
      const memberships = await TenantMembership.query({
        client: tenantContext.tenantDb as AdonisHttpContext['tenantDb'],
      })
        .where('tenant_id', tenantContext.tenantId)
        .whereIn('user_id', recipientIds)
      const allowedRecipients = new Set(memberships.map((membership) => membership.userId))

      for (const recipientId of recipientIds) {
        if (!allowedRecipients.has(recipientId)) {
          throw new Error(`Recipient ${recipientId} is not a tenant member`)
        }
      }

      const created = await notificationService.sendBatch(
        notifications.map((notification) =>
          toNotificationInput(pluginId, tenantContext.tenantId, notification)
        ),
        tenantContext.tenantDb as TransactionClient
      )
      const results = created.map(toResult)
      const count = results.filter(({ status }) => status === 'delivered').length
      if (count === 0) {
        return results
      }

      await auditEventEmitter.emit({
        tenantId: tenantContext.tenantId,
        type: AUDIT_EVENT_TYPES.PLUGIN_CUSTOM,
        actor: { type: 'plugin', id: pluginId },
        meta: {
          event: 'plugin.notification.batch_sent',
          count,
        },
      })
      return results
    },
  }
}
