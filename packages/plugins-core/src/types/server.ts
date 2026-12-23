/**
 * Server-side plugin contracts.
 *
 * These types are framework-agnostic contracts used by privileged plugins.
 * Runtime implementations are provided by the API host.
 */

import type { PluginManifest } from './manifest.js'
import type { HookListenerRegistry } from './hooks.js'

/**
 * Opaque DB client bound to tenant RLS context by the host runtime.
 */
export type TenantScopedDbClient = unknown

/**
 * Minimal request context shape expected by server plugins.
 * Host runtimes may provide a richer object.
 */
export interface PluginHttpContext {
  tenant?: { id: number }
  auth?: { user?: { id: number } }
  tenantDb?: TenantScopedDbClient
  plugin?: {
    id: string
    /** Tenant the request was authorized for. Absent on tenantless public routes. */
    tenantId?: number
    grantedCapabilities: string[]
    state?: {
      config?: Record<string, unknown> | null
    }
  }
  request?: unknown
}

export type RouteFeatureOptions = {
  requiredFeatures?: string[]
  /** Reachable without signing in. The tenant comes from the request and must have the plugin enabled. */
  public?: boolean
  /** Public route that serves no tenant: the handler gets neither a tenant nor a tenantDb */
  tenantless?: boolean
}

/**
 * Route registration contract exposed to plugins.
 */
export interface RoutesRegistrar {
  get(
    path: string,
    handler: (ctx: PluginHttpContext) => Promise<void> | void,
    options?: RouteFeatureOptions
  ): Promise<void>
  post(
    path: string,
    handler: (ctx: PluginHttpContext) => Promise<void> | void,
    options?: RouteFeatureOptions
  ): Promise<void>
  put(
    path: string,
    handler: (ctx: PluginHttpContext) => Promise<void> | void,
    options?: RouteFeatureOptions
  ): Promise<void>
  patch(
    path: string,
    handler: (ctx: PluginHttpContext) => Promise<void> | void,
    options?: RouteFeatureOptions
  ): Promise<void>
  delete(
    path: string,
    handler: (ctx: PluginHttpContext) => Promise<void> | void,
    options?: RouteFeatureOptions
  ): Promise<void>
}

/**
 * Background job registration contract (implementation-defined).
 */
export interface JobsRegistrar {
  register(name: string, handler: (payload: unknown) => Promise<void> | void): void
}

/**
 * Minimal authz contract exposed to plugins.
 */
export interface AuthzServiceContract {
  check(
    ctx: { tenantId: number; userId: number; tenantRole?: string; extra?: Record<string, unknown> },
    check: { ability: string; resource?: { type: string; id: string | number } }
  ): Promise<{ allow: boolean; reason?: string }>
}

export type UserDTO = {
  id: number
  fullName: string
  email: string
  avatarUrl: string | null
}

export interface UsersFacade {
  findById(userId: number): Promise<UserDTO | null>
  findByIds(userIds: number[]): Promise<UserDTO[]>
  search(query: string, limit?: number): Promise<UserDTO[]>
  currentUser(): Promise<UserDTO | null>
}

export type ResourceTypeDefinition = {
  type: string
  label: string
  icon?: string
  ownerPluginId: string
}

export type ResourceMeta = {
  type: string
  id: string | number
  tenantId: number
  title: string
  url: string
  createdBy?: number
  createdAt?: string
}

export type ResourceResolverContext = {
  tenantId: number
  userId: number | null
  tenantDb: TenantScopedDbClient
}

export interface ResourceProvider {
  types(): ResourceTypeDefinition[]
  resolve(
    type: string,
    id: string | number,
    ctx: ResourceResolverContext
  ): Promise<ResourceMeta | null>
  exists(type: string, id: string | number, ctx: ResourceResolverContext): Promise<boolean>
}

export interface ResourceProviderRegistry {
  register(provider: ResourceProvider): void
  getRegisteredTypes(): ResourceTypeDefinition[]
}

export interface ResourceRegistryFacade {
  getRegisteredTypes(): ResourceTypeDefinition[]
  resolve(type: string, id: string | number): Promise<ResourceMeta | null>
  exists(type: string, id: string | number): Promise<boolean>
}

export type AbilityDefinition = {
  id: string
  description: string
  resourceType?: string
}

export interface BootPermissionsRegistrar {
  registerAbilities(abilities: AbilityDefinition[]): void
}

export interface PermissionsFacade {
  check(
    userId: number,
    ability: string,
    resource?: { type: string; id: string | number }
  ): Promise<boolean>
  require(
    userId: number,
    ability: string,
    resource?: { type: string; id: string | number }
  ): Promise<void>
  grant(input: {
    userId: number
    ability: string
    resource: { type: string; id: string | number }
    grantedBy: number
  }): Promise<void>
  revoke(input: {
    userId: number
    ability: string
    resource: { type: string; id: string | number }
  }): Promise<void>
}

export type NotificationPayload = {
  recipientId: number
  type: string
  title: string
  body?: string
  url?: string
  meta?: Record<string, unknown>
}

export interface NotificationsFacade {
  send(notification: NotificationPayload): Promise<void>
  sendBatch(notifications: NotificationPayload[]): Promise<void>
}

export interface HooksFacade {
  dispatchAction(hook: string, ...args: unknown[]): Promise<void>
  applyFilters<T>(hook: string, initial: T, ...args: unknown[]): Promise<T>
}

export interface RequestScopedFacades {
  grantedCapabilities: ReadonlySet<string>
  hasCapability(capabilityId: string): boolean
  users: UsersFacade | null
  resources: ResourceRegistryFacade | null
  permissions: PermissionsFacade | null
  notifications: NotificationsFacade | null
  hooks: HooksFacade | null
}

export interface CoreFacadeFactory {
  forRequest(ctx: PluginHttpContext): RequestScopedFacades
  permissions: BootPermissionsRegistrar | null
  deploymentGrantedCapabilities: ReadonlySet<string>
}

export interface PluginFeaturePolicyService {
  has(featureId: string, ctx: PluginHttpContext): Promise<boolean>
  require(featureId: string, ctx: PluginHttpContext): Promise<void>
}

/**
 * Tenant subscription as seen by plugins ("app:billing:read").
 * `source: 'default'` means no active paid subscription: the tenant is on the
 * host free tier.
 */
export type PluginTenantSubscriptionDTO = {
  tier: { slug: string; name: string; level: number; isFree: boolean }
  source: 'subscription' | 'default'
  expiresAt: string | null
}

/**
 * A purchasable SKU with its active price for the configured payment provider.
 */
export type PluginPurchasableOfferDTO = {
  sku: string
  displayName: string
  description: string | null
  currency: string
  /** Minor units (e.g. cents) */
  unitAmount: number
}

export type PluginPurchaseCheckoutInput = {
  sku: string
  /** Must share the origin of the host FRONTEND_URL */
  successUrl: string
  /** Must share the origin of the host FRONTEND_URL */
  cancelUrl: string
}

export type PluginPurchaseCheckoutResult = {
  sessionId: string
  url: string
}

/**
 * A completed one-off purchase handed to the owning plugin for fulfilment.
 */
export type PluginPurchaseDTO = {
  id: number
  tenantId: number
  pluginId: string
  sku: string
  provider: string
  providerPaymentId: string
  /** Minor units (e.g. cents); null when the provider did not report it */
  amount: number | null
  currency: string | null
  purchasedByUserId: number | null
  completedAt: string
  /** Cumulative refunded amount in minor units (0 when never refunded) */
  refundedAmount: number
}

export type PluginPurchaseFulfillmentContext = {
  /**
   * The webhook transaction, with RLS bound to the purchase tenant.
   * Write fulfilment (e.g. credits) through it: if the handler throws, the
   * purchase and the webhook are rolled back and the provider retries.
   */
  tenantDb: TenantScopedDbClient
}

export type PluginPurchaseCompletedHandler = (
  purchase: PluginPurchaseDTO,
  context: PluginPurchaseFulfillmentContext
) => Promise<void>

/**
 * A (full or partial) refund of a recorded purchase, handed to the owning
 * plugin so it can claw back what it granted. Each provider refund is
 * delivered once; several partial refunds arrive as several events.
 */
export type PluginPurchaseRefundDTO = {
  id: number
  /** The purchase after this refund (refundedAmount includes `amount`) */
  purchase: PluginPurchaseDTO
  providerRefundId: string
  /** This refund only, in minor units */
  amount: number
  /** True once the cumulative refunds cover the purchase amount */
  fullyRefunded: boolean
  refundedAt: string
}

export type PluginPurchaseRefundedHandler = (
  refund: PluginPurchaseRefundDTO,
  context: PluginPurchaseFulfillmentContext
) => Promise<void>

/**
 * Billing service passed to plugin register().
 * Request-scoped methods only accept the host-issued route context.
 */
export interface PluginBillingService {
  /** Requires "app:billing:read". */
  getSubscription(ctx: PluginHttpContext): Promise<PluginTenantSubscriptionDTO>
  /** Requires "app:billing:purchase". Active offers for the configured provider. */
  listPurchasables(ctx: PluginHttpContext): Promise<PluginPurchasableOfferDTO[]>
  /** Requires "app:billing:purchase" and the caller's billing-manage permission. */
  createPurchaseCheckout(
    ctx: PluginHttpContext,
    input: PluginPurchaseCheckoutInput
  ): Promise<PluginPurchaseCheckoutResult>
  /**
   * Requires "app:billing:purchase". One handler per plugin; registering again
   * replaces it. Returns an unregister function.
   */
  onPurchaseCompleted(handler: PluginPurchaseCompletedHandler): () => void
  /**
   * Requires "app:billing:purchase". Called when a recorded purchase is
   * refunded, in the refund webhook transaction (throwing rolls it back and
   * the provider retries). Without a handler the refund is still recorded,
   * but nothing is clawed back. Returns an unregister function.
   */
  onPurchaseRefunded(handler: PluginPurchaseRefundedHandler): () => void
}

/**
 * Checks the capabilities granted to the plugin for the current request.
 */
export interface PluginEntitlementsService {
  has(capability: string, ctx: Pick<PluginHttpContext, 'plugin'>): boolean
  /** Throws when the capability is not granted */
  require(capability: string, ctx: Pick<PluginHttpContext, 'plugin'>): void
}

export type PluginAuditEvent = {
  action: string
  resourceType: string
  resourceId?: string | number
  metadata?: Record<string, unknown>
}

/**
 * Records audit events of the plugin. Only accepts the host-issued route context, which
 * names the tenant.
 */
export interface PluginAuditService {
  record(ctx: PluginHttpContext, event: PluginAuditEvent): Promise<void>
}

export type PluginAuthTokenDTO = {
  id: string
  kind: string
  name: string
  scopes: string[]
  metadata: Record<string, unknown> | null
  lastUsedAt: string | null
  expiresAt: string | null
  createdAt: string
}

export type PluginAuthTokenValidation =
  | { valid: true; token: PluginAuthTokenDTO; tenantId: number; userId: number }
  | { valid: false; error: string }

/**
 * Integration tokens owned by the plugin. Methods only accept the host-issued route context.
 * Only tenant owners and admins may name another user.
 */
export interface PluginAuthTokensService {
  listTokens(
    ctx: PluginHttpContext,
    input?: { kind?: string; userId?: number }
  ): Promise<PluginAuthTokenDTO[]>
  /** `tokenValue` is only available here */
  createToken(
    ctx: PluginHttpContext,
    input: {
      userId?: number
      kind: string
      name: string
      scopes: string[]
      expiresAt?: string | null
      metadata?: Record<string, unknown> | null
    }
  ): Promise<{ token: PluginAuthTokenDTO; tokenValue: string }>
  revokeToken(
    ctx: PluginHttpContext,
    input: { tokenId: string; kind?: string; userId?: number }
  ): Promise<boolean>
  validateToken(
    ctx: PluginHttpContext,
    input: { tokenValue: string; kind?: string; requiredScopes?: string[] }
  ): Promise<PluginAuthTokenValidation>
}

/**
 * Plugin server registration context.
 */
export interface ServerPluginContext {
  pluginId: string
  manifest: PluginManifest
  routes: RoutesRegistrar
  hooks: HookListenerRegistry
  entitlements: PluginEntitlementsService
  audit: PluginAuditService
  authTokens: PluginAuthTokensService
  authz: AuthzServiceContract
  db: TenantScopedDbClient
  jobs: JobsRegistrar
  featurePolicy: PluginFeaturePolicyService
  billing: PluginBillingService
  core: CoreFacadeFactory | null
}

/**
 * Error thrown when request-scoped facades are reused across requests.
 */
export class StaleFacadeUsageError extends Error {
  readonly code = 'PLUGIN_STALE_FACADE' as const
  readonly pluginId: string
  readonly staleRequestId: string
  readonly activeRequestId: string

  constructor(pluginId: string, staleRequestId: string, activeRequestId: string) {
    super(
      `Plugin "${pluginId}" attempted to use a stale facade from request "${staleRequestId}" ` +
        `while active request is "${activeRequestId}".`
    )
    this.name = 'StaleFacadeUsageError'
    this.pluginId = pluginId
    this.staleRequestId = staleRequestId
    this.activeRequestId = activeRequestId
  }
}
