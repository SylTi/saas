import logger from '@adonisjs/core/services/logger'
import type {
  PluginPurchaseCompletedHandler,
  PluginPurchaseRefundedHandler,
} from '@saas/plugins-core'

/**
 * Handlers registered by plugins via `billing.onPurchaseCompleted` /
 * `billing.onPurchaseRefunded`. One handler per plugin: a purchase (or a
 * refund) is handled exactly once, by the plugin that owns it.
 */
export class PluginHandlerRegistry<THandler> {
  private readonly handlers = new Map<string, THandler>()

  constructor(private readonly label: string) {}

  register(pluginId: string, handler: THandler): () => void {
    if (this.handlers.has(pluginId)) {
      logger.warn(`[PluginHandlerRegistry] Plugin "${pluginId}" replaced its ${this.label} handler`)
    }
    this.handlers.set(pluginId, handler)

    return () => {
      if (this.handlers.get(pluginId) === handler) {
        this.handlers.delete(pluginId)
      }
    }
  }

  get(pluginId: string): THandler | null {
    return this.handlers.get(pluginId) ?? null
  }

  unregister(pluginId: string): void {
    this.handlers.delete(pluginId)
  }

  clear(): void {
    this.handlers.clear()
  }
}

export type PurchaseHandlerRegistry = PluginHandlerRegistry<PluginPurchaseCompletedHandler>
export type RefundHandlerRegistry = PluginHandlerRegistry<PluginPurchaseRefundedHandler>

export const purchaseHandlerRegistry: PurchaseHandlerRegistry = new PluginHandlerRegistry(
  'purchase'
)
export const refundHandlerRegistry: RefundHandlerRegistry = new PluginHandlerRegistry('refund')
