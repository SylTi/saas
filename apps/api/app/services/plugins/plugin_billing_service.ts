import env from '#start/env'
import { pluginRegistry } from '@saas/plugins-core'
import type {
  PluginBillingService,
  PluginHttpContext,
  PluginManifest,
  PluginPurchasableDefinition,
  PluginPurchasableOfferDTO,
  PluginPurchaseCheckoutInput,
  PluginPurchaseCheckoutResult,
  PluginPurchaseCompletedHandler,
  PluginPurchaseRefundedHandler,
  PluginTenantSubscriptionDTO,
} from '@saas/plugins-core'
import PluginPurchasablePrice from '#models/plugin_purchasable_price'
import { FREE_TIER_SLUG } from '#models/subscription_tier'
import PaymentService from '#services/payment_service'
import { configuredPaymentProvider } from '#services/providers/payment_provider_factory'
import { can } from '#services/rbac_service'
import { ACTIONS } from '#constants/permissions'
import {
  resolveTenantSubscription,
  type ResolvedTenantSubscription,
} from '#services/tenant_subscription_resolver'
import {
  purchaseHandlerRegistry,
  refundHandlerRegistry,
} from '#services/plugin_purchases/purchase_handler_registry'
import {
  getTrustedPluginRequestScope,
  getTrustedPluginTenantId,
  type TrustedPluginRequestScope,
} from '#services/plugins/routes_registrar'
import { isValidReturnUrl } from '#utils/return_url'

export type PluginBillingErrorCode =
  | 'E_BILLING_CAPABILITY_DENIED'
  | 'E_BILLING_UNTRUSTED_CONTEXT'
  | 'E_BILLING_FORBIDDEN'
  | 'E_PURCHASABLE_UNKNOWN'
  | 'E_PURCHASABLE_UNAVAILABLE'
  | 'E_INVALID_RETURN_URL'

const ERROR_STATUS: Record<PluginBillingErrorCode, number> = {
  E_BILLING_CAPABILITY_DENIED: 403,
  E_BILLING_UNTRUSTED_CONTEXT: 403,
  E_BILLING_FORBIDDEN: 403,
  E_PURCHASABLE_UNKNOWN: 404,
  E_PURCHASABLE_UNAVAILABLE: 409,
  E_INVALID_RETURN_URL: 400,
}

export class PluginBillingError extends Error {
  readonly code: PluginBillingErrorCode
  readonly status: number

  constructor(code: PluginBillingErrorCode, message: string) {
    super(message)
    this.name = 'PluginBillingError'
    this.code = code
    this.status = ERROR_STATUS[code]
  }

  toResponse(): { error: string; message: string } {
    return { error: this.code, message: this.message }
  }
}

type PaymentGateway = Pick<PaymentService, 'providerName' | 'createPurchaseCheckout'>

export type PluginBillingDeps = {
  hasCapability: (pluginId: string, capability: string) => boolean
  getRequestScope: (ctx: unknown) => TrustedPluginRequestScope | null
  getTenantId: (ctx: unknown) => number | null
  resolveSubscription: (tenantId: number) => Promise<ResolvedTenantSubscription>
  listActivePrices: (pluginId: string, provider: string) => Promise<PluginPurchasablePrice[]>
  findActivePrice: (
    pluginId: string,
    sku: string,
    provider: string
  ) => Promise<PluginPurchasablePrice | null>
  canManageBilling: (scope: TrustedPluginRequestScope) => Promise<boolean>
  createPaymentGateway: () => Promise<PaymentGateway>
  configuredProvider: () => string
  frontendOrigin: () => string
  registerPurchaseHandler: (pluginId: string, handler: PluginPurchaseCompletedHandler) => () => void
  registerRefundHandler: (pluginId: string, handler: PluginPurchaseRefundedHandler) => () => void
}

const defaultDeps: PluginBillingDeps = {
  hasCapability: (pluginId, capability) => pluginRegistry.hasCapability(pluginId, capability),
  getRequestScope: getTrustedPluginRequestScope,
  getTenantId: getTrustedPluginTenantId,
  resolveSubscription: resolveTenantSubscription,
  listActivePrices: (pluginId, provider) =>
    PluginPurchasablePrice.listActiveForPlugin(pluginId, provider),
  findActivePrice: (pluginId, sku, provider) =>
    PluginPurchasablePrice.findActive(pluginId, sku, provider),
  canManageBilling: async (scope) => can(scope.actorRole ?? '', ACTIONS.BILLING_MANAGE),
  createPaymentGateway: () => PaymentService.create(),
  configuredProvider: configuredPaymentProvider,
  frontendOrigin: () => new URL(env.get('FRONTEND_URL', 'http://localhost:3000')).origin,
  registerPurchaseHandler: (pluginId, handler) =>
    purchaseHandlerRegistry.register(pluginId, handler),
  registerRefundHandler: (pluginId, handler) => refundHandlerRegistry.register(pluginId, handler),
}

const READ_CAPABILITY = 'app:billing:read'
const PURCHASE_CAPABILITY = 'app:billing:purchase'

class DefaultPluginBillingService implements PluginBillingService {
  private readonly purchasables: ReadonlyMap<string, PluginPurchasableDefinition>

  constructor(
    private readonly pluginId: string,
    manifest: PluginManifest,
    private readonly deps: PluginBillingDeps
  ) {
    this.purchasables = new Map((manifest.purchasables ?? []).map((item) => [item.sku, item]))
  }

  /** Reading the plan acts for nobody: public tenant routes, jobs and tenant transactions may */
  async getSubscription(ctx: PluginHttpContext): Promise<PluginTenantSubscriptionDTO> {
    this.requireCapability(READ_CAPABILITY)
    const tenantId = this.deps.getTenantId(ctx)
    if (tenantId === null) {
      throw new PluginBillingError(
        'E_BILLING_UNTRUSTED_CONTEXT',
        'Reading the plan requires a host-issued context that acts for a tenant'
      )
    }
    const { tier, subscription } = await this.deps.resolveSubscription(tenantId)

    return {
      tier: {
        slug: tier.slug,
        name: tier.name,
        level: tier.level,
        isFree: tier.slug === FREE_TIER_SLUG,
      },
      source: subscription ? 'subscription' : 'default',
      expiresAt: subscription?.expiresAt?.toISO() ?? null,
    }
  }

  async listPurchasables(ctx: PluginHttpContext): Promise<PluginPurchasableOfferDTO[]> {
    this.requireCapability(PURCHASE_CAPABILITY)
    this.requireScope(ctx)
    const prices = await this.deps.listActivePrices(this.pluginId, this.deps.configuredProvider())

    return prices.flatMap((price) => {
      const definition = this.purchasables.get(price.sku)
      if (!definition) return []
      return [
        {
          sku: price.sku,
          displayName: definition.displayName,
          description: definition.description ?? null,
          currency: price.currency,
          unitAmount: price.unitAmount,
        },
      ]
    })
  }

  async createPurchaseCheckout(
    ctx: PluginHttpContext,
    input: PluginPurchaseCheckoutInput
  ): Promise<PluginPurchaseCheckoutResult> {
    this.requireCapability(PURCHASE_CAPABILITY)
    const scope = this.requireScope(ctx)
    this.requireDeclaredSku(input.sku)
    this.requireReturnUrls(input)

    if (!(await this.deps.canManageBilling(scope))) {
      throw new PluginBillingError(
        'E_BILLING_FORBIDDEN',
        'You do not have permission to manage billing'
      )
    }

    const gateway = await this.deps.createPaymentGateway()
    const price = await this.deps.findActivePrice(this.pluginId, input.sku, gateway.providerName)
    if (!price) {
      throw new PluginBillingError(
        'E_PURCHASABLE_UNAVAILABLE',
        `"${input.sku}" has no active price for the "${gateway.providerName}" payment provider`
      )
    }

    return gateway.createPurchaseCheckout({
      tenantId: scope.tenantId,
      price,
      purchasedByUserId: scope.actorUserId,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
    })
  }

  onPurchaseCompleted(handler: PluginPurchaseCompletedHandler): () => void {
    this.requireCapability(PURCHASE_CAPABILITY)
    return this.deps.registerPurchaseHandler(this.pluginId, handler)
  }

  onPurchaseRefunded(handler: PluginPurchaseRefundedHandler): () => void {
    this.requireCapability(PURCHASE_CAPABILITY)
    return this.deps.registerRefundHandler(this.pluginId, handler)
  }

  private requireCapability(capability: string): void {
    if (!this.deps.hasCapability(this.pluginId, capability)) {
      throw new PluginBillingError(
        'E_BILLING_CAPABILITY_DENIED',
        `Plugin "${this.pluginId}" requires capability "${capability}" but it was not granted`
      )
    }
  }

  private requireScope(ctx: PluginHttpContext): TrustedPluginRequestScope {
    const scope = this.deps.getRequestScope(ctx)
    if (!scope) {
      throw new PluginBillingError(
        'E_BILLING_UNTRUSTED_CONTEXT',
        'Purchases require the host-issued context of a signed-in tenant member'
      )
    }
    return scope
  }

  private requireDeclaredSku(sku: string): void {
    if (!this.purchasables.has(sku)) {
      throw new PluginBillingError(
        'E_PURCHASABLE_UNKNOWN',
        `Plugin "${this.pluginId}" does not declare purchasable "${sku}"`
      )
    }
  }

  private requireReturnUrls(input: PluginPurchaseCheckoutInput): void {
    const origin = this.deps.frontendOrigin()
    if (!isValidReturnUrl(input.successUrl, origin) || !isValidReturnUrl(input.cancelUrl, origin)) {
      throw new PluginBillingError(
        'E_INVALID_RETURN_URL',
        `successUrl and cancelUrl must use the application origin (${origin})`
      )
    }
  }
}

export function createPluginBillingService(input: {
  pluginId: string
  manifest: PluginManifest
  deps?: Partial<PluginBillingDeps>
}): PluginBillingService {
  return new DefaultPluginBillingService(input.pluginId, input.manifest, {
    ...defaultDeps,
    ...input.deps,
  })
}
