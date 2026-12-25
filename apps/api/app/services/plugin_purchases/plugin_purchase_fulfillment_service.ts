import { DateTime } from 'luxon'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { hookRegistry } from '@saas/plugins-core'
import PluginPurchasablePrice from '#models/plugin_purchasable_price'
import PluginPurchase from '#models/plugin_purchase'
import { auditEventEmitter } from '#services/audit_event_emitter'
import { AUDIT_EVENT_TYPES } from '#constants/audit_events'
import { setTenantOnlyRlsContext } from '#utils/rls_context'
import type { ProviderPurchase } from '#services/plugin_purchases/provider_purchase_extractors'
import {
  purchaseHandlerRegistry,
  type PurchaseHandlerRegistry,
} from '#services/plugin_purchases/purchase_handler_registry'

export type FulfillmentOutcome = 'fulfilled' | 'duplicate' | 'not_paid'

export class PurchaseFulfillmentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PurchaseFulfillmentError'
  }
}

/**
 * Records a completed one-off purchase and runs the owning plugin's handler
 * inside the webhook transaction.
 *
 * Any failure (unknown price, provider mismatch, missing or failing handler)
 * throws: the webhook transaction rolls back, the event is not marked as
 * processed, and the provider retries. Nothing is recorded half-way.
 */
export class PluginPurchaseFulfillmentService {
  constructor(private readonly handlers: PurchaseHandlerRegistry = purchaseHandlerRegistry) {}

  async fulfill(
    purchase: ProviderPurchase,
    trx: TransactionClientContract
  ): Promise<FulfillmentOutcome> {
    if (!purchase.paid) {
      return 'not_paid'
    }

    const price = await this.resolvePrice(purchase, trx)
    // The plugin handler gets this transaction: never the system identity
    await setTenantOnlyRlsContext(trx, purchase.metadata.tenantId)

    const existing = await PluginPurchase.query({ client: trx })
      .where('provider', purchase.provider)
      .where('providerPaymentId', purchase.providerPaymentId)
      .first()
    if (existing) {
      return 'duplicate'
    }

    const handler = this.handlers.get(price.pluginId)
    if (!handler) {
      throw new PurchaseFulfillmentError(
        `No purchase handler registered for plugin "${price.pluginId}"`
      )
    }

    const record = await this.createRecord(purchase, price, trx)
    await handler(record.toPluginDTO(), { tenantDb: trx })
    trx.after('commit', () => this.emitCompleted(record))
    return 'fulfilled'
  }

  private async resolvePrice(
    purchase: ProviderPurchase,
    trx: TransactionClientContract
  ): Promise<PluginPurchasablePrice> {
    const price = await PluginPurchasablePrice.findForWebhook(
      purchase.metadata.purchasablePriceId,
      trx
    )
    if (!price) {
      throw new PurchaseFulfillmentError(
        `Purchasable price ${purchase.metadata.purchasablePriceId} not found`
      )
    }
    if (price.provider !== purchase.provider) {
      throw new PurchaseFulfillmentError(
        `Purchasable price ${price.id} belongs to provider "${price.provider}", not "${purchase.provider}"`
      )
    }
    if (purchase.providerPriceId !== null && purchase.providerPriceId !== price.providerPriceId) {
      throw new PurchaseFulfillmentError(
        `Purchased item "${purchase.providerPriceId}" does not match purchasable price ${price.id}`
      )
    }
    return price
  }

  private async createRecord(
    purchase: ProviderPurchase,
    price: PluginPurchasablePrice,
    trx: TransactionClientContract
  ): Promise<PluginPurchase> {
    return PluginPurchase.create(
      {
        tenantId: purchase.metadata.tenantId,
        pluginId: price.pluginId,
        sku: price.sku,
        purchasablePriceId: price.id,
        provider: purchase.provider,
        providerPaymentId: purchase.providerPaymentId,
        providerPaymentReference: purchase.providerPaymentReference,
        amount: purchase.amount,
        currency: purchase.currency,
        purchasedByUserId: purchase.metadata.purchasedByUserId,
        completedAt: DateTime.now(),
        refundedAmount: 0,
      },
      { client: trx }
    )
  }

  private emitCompleted(record: PluginPurchase): void {
    auditEventEmitter.emit({
      type: AUDIT_EVENT_TYPES.BILLING_PURCHASE_COMPLETE,
      tenantId: record.tenantId,
      actor: auditEventEmitter.createServiceActor(record.provider),
      resource: { type: 'plugin_purchase', id: record.id },
      meta: {
        pluginId: record.pluginId,
        sku: record.sku,
        amount: record.amount,
        currency: record.currency,
      },
    })

    void hookRegistry.doAction('billing:purchase_completed', {
      tenantId: record.tenantId,
      purchaseId: record.id,
      pluginId: record.pluginId,
      sku: record.sku,
      amount: record.amount,
      currency: record.currency,
    })
  }
}

export const pluginPurchaseFulfillmentService = new PluginPurchaseFulfillmentService()
