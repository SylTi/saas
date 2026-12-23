import { hookRegistry } from '@saas/plugins-core'
import type { AuditEventResource, PaymentProviderName } from '@saas/shared'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { AUDIT_EVENT_TYPES } from '#constants/audit_events'
import type Subscription from '#models/subscription'
import type { SubscriptionStatus } from '#models/subscription'
import { auditEventEmitter } from '#services/audit_event_emitter'

/**
 * Audit events and plugin hooks of the subscription webhooks, shared by the payment providers.
 * Everything is announced once the transaction of the webhook commits, never before.
 */

/** Price as the provider reports it; a provider that does not report one leaves it out */
interface ReportedPrice {
  amount?: unknown
  currency?: unknown
  interval?: unknown
}

type AuditMeta = Record<string, unknown>

function announce(hook: string, payload: Record<string, unknown>): void {
  hookRegistry.doAction(hook, payload).catch(() => {})
}

export function announceSubscriptionCreated(
  provider: PaymentProviderName,
  subscription: Subscription,
  details: { customerId: string; price: ReportedPrice; meta: AuditMeta },
  trx: TransactionClientContract
): void {
  trx.after('commit', () => {
    const { id, tenantId, tierId, providerSubscriptionId } = subscription
    auditEventEmitter.emit({
      type: AUDIT_EVENT_TYPES.SUBSCRIPTION_CREATE,
      tenantId,
      actor: auditEventEmitter.createServiceActor(provider),
      resource: { type: 'subscription', id },
      meta: { tierId, ...details.meta },
    })
    announce('billing:customer_created', { tenantId, customerId: details.customerId })
    announce('billing:subscription_created', {
      tenantId,
      subscriptionId: id,
      tierId,
      providerSubscriptionId,
      ...details.price,
    })
  })
}

export function announceSubscriptionUpdated(
  provider: PaymentProviderName,
  subscription: Subscription,
  details: { previousStatus: SubscriptionStatus; price?: ReportedPrice; meta: AuditMeta },
  trx: TransactionClientContract
): void {
  trx.after('commit', () => {
    const { id, tenantId, tierId, status } = subscription
    auditEventEmitter.emit({
      type: AUDIT_EVENT_TYPES.SUBSCRIPTION_UPDATE,
      tenantId,
      actor: auditEventEmitter.createServiceActor(provider),
      resource: { type: 'subscription', id },
      meta: { status, ...details.meta },
    })
    announce('billing:subscription_updated', {
      tenantId,
      subscriptionId: id,
      status,
      previousStatus: details.previousStatus,
      tierId,
      ...details.price,
    })
  })
}

export function announceSubscriptionCancelled(
  provider: PaymentProviderName,
  subscription: Subscription,
  meta: AuditMeta,
  trx: TransactionClientContract
): void {
  trx.after('commit', () => {
    const { id, tenantId, tierId } = subscription
    auditEventEmitter.emit({
      type: AUDIT_EVENT_TYPES.SUBSCRIPTION_CANCEL,
      tenantId,
      actor: auditEventEmitter.createServiceActor(provider),
      resource: { type: 'subscription', id },
      meta,
    })
    announce('billing:subscription_cancelled', { tenantId, subscriptionId: id, tierId })
  })
}

/**
 * @param failure.subscriptionId - Provider ID; the subscription may be unknown to us
 */
export function announcePaymentFailed(
  provider: PaymentProviderName,
  failure: {
    tenantId: number | null
    subscriptionId: string | null
    invoiceId: string | undefined
    resource: AuditEventResource
    meta: AuditMeta
  },
  trx: TransactionClientContract
): void {
  const { tenantId, subscriptionId, invoiceId, resource, meta } = failure
  trx.after('commit', () => {
    auditEventEmitter.emit({
      type: AUDIT_EVENT_TYPES.BILLING_PAYMENT_FAILURE,
      tenantId,
      actor: auditEventEmitter.createServiceActor(provider),
      resource: subscriptionId ? resource : undefined,
      meta,
    })
    announce('billing:payment_failed', { tenantId, subscriptionId, invoiceId })
  })
}

export function announceInvoicePaid(
  provider: PaymentProviderName,
  subscription: Subscription,
  invoice: {
    invoiceId: string | undefined
    amountPaid: number | undefined
    currency: string | undefined
    meta: AuditMeta
  },
  trx: TransactionClientContract
): void {
  const { invoiceId, amountPaid, currency, meta } = invoice
  trx.after('commit', () => {
    const { id, tenantId } = subscription
    auditEventEmitter.emit({
      type: AUDIT_EVENT_TYPES.BILLING_PAYMENT_SUCCESS,
      tenantId,
      actor: auditEventEmitter.createServiceActor(provider),
      resource: { type: 'subscription', id },
      meta: { ...meta, amountPaid },
    })
    announce('billing:invoice_paid', {
      tenantId,
      subscriptionId: id,
      amountPaid,
      currency,
      invoiceId,
    })
  })
}
