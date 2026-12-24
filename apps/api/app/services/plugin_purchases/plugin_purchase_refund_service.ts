import { DateTime } from 'luxon'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import logger from '@adonisjs/core/services/logger'
import { hookRegistry } from '@saas/plugins-core'
import PluginPurchase from '#models/plugin_purchase'
import PluginPurchaseRefund from '#models/plugin_purchase_refund'
import { auditEventEmitter } from '#services/audit_event_emitter'
import { AUDIT_EVENT_TYPES } from '#constants/audit_events'
import { setSystemRlsContext, setTenantOnlyRlsContext } from '#utils/rls_context'
import type { ProviderRefund } from '#services/plugin_purchases/provider_refund_extractors'
import {
  refundHandlerRegistry,
  type RefundHandlerRegistry,
} from '#services/plugin_purchases/purchase_handler_registry'

export type RefundOutcome = 'refunded' | 'duplicate' | 'unknown_purchase'

/**
 * Records a refund of a one-off plugin purchase and lets the owning plugin
 * claw back what it granted, inside the refund webhook transaction.
 *
 * - The purchase is found under the system identity (refund events do not
 *   carry the tenant), then locked under its tenant RLS context. Events that
 *   match no recorded purchase (e.g. a refunded subscription charge) are
 *   ignored.
 * - Each provider refund is recorded once (unique provider refund ID); for
 *   providers reporting cumulative totals, only the new part is refunded.
 * - A failing plugin handler throws: nothing is recorded, the webhook fails
 *   and the provider retries. A plugin without a refund handler still gets the
 *   refund recorded (nothing to claw back).
 */
export class PluginPurchaseRefundService {
  constructor(private readonly handlers: RefundHandlerRegistry = refundHandlerRegistry) {}

  async refund(refund: ProviderRefund, trx: TransactionClientContract): Promise<RefundOutcome> {
    const found = await this.findPurchase(refund, trx)
    if (!found) {
      if (refund.markedAsPurchase) {
        logger.warn(
          { provider: refund.provider, paymentKey: refund.paymentKey },
          'Refund received for an unrecorded plugin purchase; ignoring'
        )
      }
      return 'unknown_purchase'
    }

    // The plugin handler gets this transaction: never the system identity
    await setTenantOnlyRlsContext(trx, found.tenantId)
    const purchase = await PluginPurchase.query({ client: trx })
      .where('id', found.id)
      .forUpdate()
      .firstOrFail()

    const amount = await this.newRefundAmount(refund, purchase, trx)
    if (amount === null) {
      return 'duplicate'
    }

    const record = await this.recordRefund(refund, purchase, amount, trx)
    await this.runHandler(record, purchase, trx)
    trx.after('commit', () => this.emitRefunded(record, purchase))
    return 'refunded'
  }

  private async findPurchase(
    refund: ProviderRefund,
    trx: TransactionClientContract
  ): Promise<PluginPurchase | null> {
    await setSystemRlsContext(trx)
    return PluginPurchase.query({ client: trx })
      .where('provider', refund.provider)
      .where(refund.lookup, refund.paymentKey)
      .first()
  }

  /**
   * Amount of this refund, or null when it was already recorded.
   */
  private async newRefundAmount(
    refund: ProviderRefund,
    purchase: PluginPurchase,
    trx: TransactionClientContract
  ): Promise<number | null> {
    const existing = await PluginPurchaseRefund.query({ client: trx })
      .where('provider', refund.provider)
      .where('providerRefundId', refund.providerRefundId)
      .first()
    if (existing) {
      return null
    }

    const amount =
      refund.refunded.kind === 'increment'
        ? refund.refunded.amount
        : refund.refunded.total - purchase.refundedAmount
    return amount > 0 ? amount : null
  }

  private async recordRefund(
    refund: ProviderRefund,
    purchase: PluginPurchase,
    amount: number,
    trx: TransactionClientContract
  ): Promise<PluginPurchaseRefund> {
    const refundedAt = DateTime.now()
    const record = await PluginPurchaseRefund.create(
      {
        tenantId: purchase.tenantId,
        pluginPurchaseId: purchase.id,
        provider: refund.provider,
        providerRefundId: refund.providerRefundId,
        amount,
        refundedAt,
      },
      { client: trx }
    )

    purchase.refundedAmount += amount
    purchase.refundedAt = refundedAt
    await purchase.useTransaction(trx).save()
    return record
  }

  private async runHandler(
    record: PluginPurchaseRefund,
    purchase: PluginPurchase,
    trx: TransactionClientContract
  ): Promise<void> {
    const handler = this.handlers.get(purchase.pluginId)
    if (!handler) {
      logger.warn(
        { pluginId: purchase.pluginId, purchaseId: purchase.id },
        'No refund handler registered; refund recorded without clawback'
      )
      return
    }
    await handler(record.toPluginDTO(purchase), { tenantDb: trx })
  }

  private emitRefunded(record: PluginPurchaseRefund, purchase: PluginPurchase): void {
    auditEventEmitter.emit({
      type: AUDIT_EVENT_TYPES.BILLING_PURCHASE_REFUND,
      tenantId: purchase.tenantId,
      actor: auditEventEmitter.createServiceActor(purchase.provider),
      resource: { type: 'plugin_purchase', id: purchase.id },
      meta: {
        pluginId: purchase.pluginId,
        sku: purchase.sku,
        refundId: record.id,
        amount: record.amount,
        refundedAmount: purchase.refundedAmount,
        currency: purchase.currency,
      },
    })

    void hookRegistry.doAction('billing:purchase_refunded', {
      tenantId: purchase.tenantId,
      purchaseId: purchase.id,
      refundId: record.id,
      pluginId: purchase.pluginId,
      sku: purchase.sku,
      amount: record.amount,
      refundedAmount: purchase.refundedAmount,
      fullyRefunded: purchase.isFullyRefunded,
      currency: purchase.currency,
    })
  }
}

export const pluginPurchaseRefundService = new PluginPurchaseRefundService()
