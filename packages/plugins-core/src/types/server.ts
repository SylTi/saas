/**
 * Server-side plugin contracts.
 *
 * These types are framework-agnostic contracts used by privileged plugins.
 * Runtime implementations are provided by the API host.
 */

import type { PluginManifest } from './manifest.js'
import type { HookDispatchResult, HookListenerRegistry } from './hooks.js'

/**
 * Opaque DB client bound to tenant RLS context by the host runtime.
 */
export type TenantScopedDbClient = unknown

/**
 * Minimal request context shape expected by server plugins.
 * Host runtimes may provide a richer object.
 */
export interface PluginHttpContext {
  /** Tenant the signed-in user is a member of. Absent on public routes: see plugin.tenantId */
  tenant?: { id: number }
  auth?: { user?: { id: number } }
  /**
   * Request transaction bound to the tenant. Absent on tenantless public routes. On public
   * tenant routes and in jobs it has no acting user, so it does not reach the `tenants` table
   */
  tenantDb?: TenantScopedDbClient
  plugin?: {
    id: string
    /** Set on public tenant routes, where `tenant` is absent: the tenant of the request. It has the plugin enabled */
    tenantId?: number
    grantedCapabilities: string[]
    state?: {
      config?: Record<string, unknown> | null
    }
  }
  /** Set when an auth token of a kind with `routes` authenticated the request instead of a session */
  authToken?: PluginRequestAuthToken
  request?: unknown
}

/** The verified auth token behind a request */
export type PluginRequestAuthToken = {
  id: string
  pluginId: string
  kind: string
  tenantId: number
  userId: number
  scopes: string[]
}

/** Role of a member in a tenant */
export type TenantMemberRole = 'owner' | 'admin' | 'member' | 'viewer'

export type RouteFeatureOptions = {
  requiredFeatures?: string[]
  /** Private routes only: the caller's role in the tenant must be one of these, or the route answers 403 */
  roles?: TenantMemberRole[]
  /** Reachable without signing in. The tenant comes from the request and must have the plugin enabled. */
  public?: boolean
  /** Public route that serves no tenant: the handler gets neither a tenant nor a tenantDb */
  tenantless?: boolean
  /**
   * Private routes only: the `WWW-Authenticate` header of the route's `401` answers, such as
   * `Bearer resource_metadata="https://app.example.com/.well-known/oauth-protected-resource/..."`.
   * A function is called for each `401` answer; it returns null to send no header.
   */
  challenge?: string | (() => string | null)
  /**
   * Private routes only: the route serves auth-token requests only. A request without a token,
   * a session one included, gets `401` before the handler, and the route needs no CSRF token.
   */
  tokenOnly?: boolean
  /**
   * Tier C and main-app only, for a path under `/admin/`: the route serves the administrators
   * of the app (users with the `admin` role), whatever their tenant. Others get `401` or `403`. No tenant
   * is resolved: the handler gets neither a tenant nor a `tenantDb`, and reaches the plugin's
   * platform tables through `platformDb`. Cannot be combined with the other options.
   */
  admin?: boolean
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
  /**
   * Tier C and main-app: answer `GET /.well-known/{name}` and every path below it at the site
   * root, for a name the manifest declares in `wellKnown`. The route is public and tenantless. The path
   * below the name is in `ctx.params['*']`, as segments.
   */
  wellKnown(name: string, handler: (ctx: PluginHttpContext) => Promise<void> | void): Promise<void>
}

export interface PluginLogMethod {
  (message: string): void
  (details: object, message: string): void
}

export interface PluginLogger {
  info: PluginLogMethod
  warn: PluginLogMethod
  error: PluginLogMethod
}

/**
 * What a job handler receives: one run for one tenant. `core.forRequest()`, `featurePolicy`
 * and `audit` accept it like a route context. There is no signed-in user, so `billing` and
 * `authTokens` refuse it.
 */
export interface PluginJobContext extends PluginHttpContext {
  jobName: string
  tenant: { id: number }
  plugin: NonNullable<PluginHttpContext['plugin']> & { tenantId: number }
  /** Names the plugin, the job and the tenant in every line */
  logger: PluginLogger
}

/**
 * Background job registration contract ("app:jobs").
 */
export interface JobsRegistrar {
  /**
   * The handler is called once per run for each tenant that has the plugin enabled, in a
   * transaction of its own (`tenantDb`) that is rolled back when the handler throws.
   * Throws when the plugin already registered a job with this name.
   */
  register(name: string, handler: (job: PluginJobContext) => Promise<void> | void): void
}

export type PluginHttpRequestOptions = {
  /** Defaults to GET */
  method?: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS'
  headers?: Record<string, string>
  body?: string | Uint8Array
  /** For the whole exchange, name resolution and body included. Default 10 000, at most 60 000 */
  timeoutMs?: number
  /** Default 1 MiB, at most 10 MiB */
  maxResponseBytes?: number
}

export type PluginHttpResponse = {
  status: number
  /** True for a 2xx status. Redirects are returned, not followed */
  ok: boolean
  /** Lower-case names; repeated headers are joined with ", " */
  headers: Record<string, string>
  /** Decoded as UTF-8 */
  body: string
  /** True when the body was longer than maxResponseBytes: `body` holds its beginning */
  truncated: boolean
}

/**
 * Outbound HTTP for plugins ("app:http"). Use it instead of `fetch` for every URL that a
 * tenant or a user can influence. Failures are OutboundRequestErrors.
 */
export interface PluginHttpService {
  request(url: string, options?: PluginHttpRequestOptions): Promise<PluginHttpResponse>
  /** Runs the checks of `request` without sending anything, to validate a URL being saved */
  assertUrlAllowed(url: string): Promise<void>
}

export type OutboundRequestErrorCode =
  /** The host policy refuses this request: sending it again cannot succeed */
  | 'E_OUTBOUND_REFUSED'
  | 'E_OUTBOUND_TIMEOUT'
  /** Name resolution, connection, TLS or protocol failure */
  | 'E_OUTBOUND_NETWORK'

/**
 * Error of an outbound request that got no response.
 */
export class OutboundRequestError extends Error {
  readonly code: OutboundRequestErrorCode

  constructor(code: OutboundRequestErrorCode, message: string) {
    super(message)
    this.name = 'OutboundRequestError'
    this.code = code
  }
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

export type NotificationResult = {
  /** 'suppressed' when a listener of `notification:deliver` refused it: nothing was created */
  status: 'delivered' | 'suppressed'
}

/**
 * The notification a listener of the `notification:deliver` filter decides about.
 */
export type NotificationDeliveryRequest = {
  tenantId: number
  recipientId: number
  type: string
}

export interface NotificationsFacade {
  send(notification: NotificationPayload): Promise<NotificationResult>
  /** One result per notification, in the same order */
  sendBatch(notifications: NotificationPayload[]): Promise<NotificationResult[]>
}

/**
 * Hooks dispatched here belong to the tenant of the request: only the plugins enabled for
 * it handle them, whatever tenant the arguments name.
 */
export interface HooksFacade {
  /** Tells how many handlers ran. Never rejects because of a handler */
  dispatchAction(hook: string, ...args: unknown[]): Promise<HookDispatchResult>
  applyFilters<T>(hook: string, initial: T, ...args: unknown[]): Promise<T>
}

/**
 * A facade is null when its capability is not granted. On public tenant routes `hooks` and
 * `notifications` work as usual; the methods of `users`, `resources` and `permissions` throw
 * PluginActorRequiredError. On tenantless routes every facade is null.
 */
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

/**
 * Tells whether the plugin is enabled for a tenant. For code the core does not check: the
 * handlers of tenantless hooks and routes.
 */
export interface PluginStateService {
  /**
   * Only about the calling plugin. False for an unknown or deleted tenant. For another tenant
   * than the caller's it uses one of a few connections kept for this: do not call it in a loop.
   */
  isEnabledForTenant(tenantId: number): Promise<boolean>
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
   * The webhook transaction, with RLS bound to the purchase tenant and no acting user:
   * like in a public route, it only reaches rows that belong to the tenant.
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
 * Request-scoped methods only accept a context the host issued.
 */
export interface PluginBillingService {
  /**
   * Requires "app:billing:read". Plan of the tenant of the context: a private route, and also a
   * public tenant route, a job or `platformDb.tenantTransaction()`, which have no signed-in user.
   */
  getSubscription(ctx: PluginHttpContext): Promise<PluginTenantSubscriptionDTO>
  /**
   * Requires "app:billing:purchase" and a private route context with a signed-in member, like
   * createPurchaseCheckout(). Active offers for the configured provider.
   */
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
 * names the tenant, or, on an `admin` route, the app administrator: the event then has no
 * tenant and the administrator as actor.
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
  /**
   * Tier C or main-app, with "core:auth-tokens:issue": issue a token of an `issuer: "oauth"`
   * kind to a member of a tenant. Needs no route context, so it also works on tenantless routes.
   * Throws a PluginAuthTokenIssueError when the kind, the scopes or the user are refused.
   */
  issue(input: PluginOAuthTokenIssueInput): Promise<{ token: PluginAuthTokenDTO; tokenValue: string }>
  /**
   * Same capability: revoke a token of an `issuer: "oauth"` kind. False when it does not exist.
   */
  revokeIssued(input: { tenantId: number; tokenId: string }): Promise<boolean>
}

export type PluginOAuthTokenIssueInput = {
  /** Plugin that declares the kind */
  pluginId: string
  kind: string
  tenantId: number
  /** Must be a member of the tenant */
  userId: number
  /** Scopes of the kind; its required scopes must be included */
  scopes: string[]
  /** ISO 8601, in the future */
  expiresAt: string
  /** Shown wherever the tokens are listed, e.g. the name of the OAuth client */
  name: string
  metadata?: Record<string, unknown> | null
}

export type PluginAuthTokenIssueErrorCode =
  /** Unknown kind, a kind without `issuer: "oauth"`, or one whose routes the caller does not serve */
  | 'E_TOKEN_KIND'
  /** A scope outside the kind, or a required scope missing */
  | 'E_TOKEN_SCOPES'
  /** The user is not a member of the tenant */
  | 'E_TOKEN_OWNER'
  /** A quota or an issuance policy of the tenant refuses the token */
  | 'E_TOKEN_POLICY'

/**
 * Refusal of `authTokens.issue()`.
 */
export class PluginAuthTokenIssueError extends Error {
  readonly code: PluginAuthTokenIssueErrorCode

  constructor(code: PluginAuthTokenIssueErrorCode, message: string) {
    super(message)
    this.name = 'PluginAuthTokenIssueError'
    this.code = code
  }
}

/**
 * Opaque DB client bound to the platform context of one plugin by the host runtime.
 */
export type PlatformDbClient = unknown

/**
 * Database access to the plugin's platform tables ("core:db:platform", Tier C and main-app).
 *
 * Not bound to a request: it works on any route, tenantless or not, in listeners and in jobs.
 * The transaction only reaches the platform tables of this plugin: tenant tables and the
 * core tables see no tenant and no user in it.
 */
export interface PluginPlatformDb {
  /**
   * Run the callback in a transaction of its own, committed when it returns and rolled back
   * when it throws. It takes a connection from a small pool shared by every plugin: keep it
   * short, do not nest calls, and await nothing but its queries.
   */
  transaction<T>(callback: (trx: PlatformDbClient) => Promise<T>): Promise<T>
  /**
   * Run the callback in a transaction bound to one tenant, with no acting user, like the
   * `tenantDb` of a job: for tenantless code that finds its tenant in the request, such as the
   * token endpoint of an OAuth server. Needs "app:db:read" or "app:db:write" too.
   *
   * Rejects with PluginTenantDisabledError, without calling it, when the plugin is not enabled
   * for the tenant. The core services the callback calls use the same transaction. `ctx`
   * works with `audit.record()`. Same pool and rules as `transaction()`: do not nest calls,
   * and use `ctx.tenantDb` instead on a route that already has one.
   */
  tenantTransaction<T>(
    tenantId: number,
    callback: (tenantDb: TenantScopedDbClient, ctx: PluginHttpContext) => Promise<T>
  ): Promise<T>
}

/**
 * Refusal of `platformDb.tenantTransaction()`: the plugin is not enabled for the tenant, or
 * the tenant does not exist.
 */
export class PluginTenantDisabledError extends Error {
  readonly code = 'E_PLUGIN_TENANT_DISABLED' as const
  readonly pluginId: string
  readonly tenantId: number

  constructor(pluginId: string, tenantId: number) {
    super(`Plugin "${pluginId}" is not enabled for tenant ${tenantId}`)
    this.name = 'PluginTenantDisabledError'
    this.pluginId = pluginId
    this.tenantId = tenantId
  }
}

export type PluginMailMessage = {
  /** One address, or a list of at most 5 */
  to: string | string[]
  /** One line, at most 200 characters */
  subject: string
  /** At most 100 KB */
  html: string
  /** Plain-text version, at most 100 KB */
  text?: string
}

export type PluginMailResult = {
  /** The provider's message id, when it gives one */
  id: string | null
}

/**
 * Email sending for a Tier C or main-app plugin ("core:service:mail:send"), through the core
 * mail service: the provider and the sender address are the ones the app configured (`MAIL_PROVIDER`,
 * `MAIL_FROM_ADDRESS`). Not bound to a request, so it works on any route, tenantless or not,
 * in listeners and in jobs.
 */
export interface PluginMailService {
  /**
   * Each mail is audited and counts in a limit of 60 per minute for the plugin. Throws a
   * PluginMailError when the message is refused, the limit is reached or the provider fails.
   */
  send(message: PluginMailMessage): Promise<PluginMailResult>
}

export type PluginMailErrorCode =
  /** A recipient, the subject or a body is missing, malformed or too long */
  | 'E_MAIL_INVALID'
  /** The plugin sent too many mails in the last minute: try again later */
  | 'E_MAIL_RATE_LIMITED'
  /** The provider refused the mail or could not be reached */
  | 'E_MAIL_DELIVERY'

/**
 * Refusal or failure of `mail.send()`.
 */
export class PluginMailError extends Error {
  readonly code: PluginMailErrorCode

  constructor(code: PluginMailErrorCode, message: string) {
    super(message)
    this.name = 'PluginMailError'
    this.code = code
  }
}

export type PluginMailContactResult =
  | { done: true }
  /** The mail provider cannot manage contacts (see `available`): nothing was called */
  | { done: false; reason: string }

export type PluginMailNotice = {
  email: string
  /** `bounced`: a hard bounce. Soft bounces are left out */
  reason: 'unsubscribed' | 'complained' | 'bounced'
}

/**
 * The contact list of the core mail provider, for a Tier C or main-app plugin
 * ("core:service:mail:contacts"). The provider and the list are the ones the app configured
 * (`MAIL_PROVIDER` and its list setting, such as `BREVO_LIST_ID`). Not bound to a request.
 */
export interface PluginMailContactsService {
  /**
   * Whether the provider manages a contact list: false for providers without a list API
   * (postmark, smtp) or when its contact settings are not set. The calls then do nothing and resolve
   * `{ done: false, reason }`. With MAIL_PROVIDER=log the calls are written to the server log.
   */
  readonly available: boolean
  /** Puts the address on the list. Done when it is there already */
  add(email: string): Promise<PluginMailContactResult>
  /** Takes the address off the list. Done when it was not on it */
  remove(email: string): Promise<PluginMailContactResult>
  /** Marks the address unsubscribed with the provider, so its campaigns never reach it again */
  unsubscribe(email: string): Promise<PluginMailContactResult>
  /**
   * The unsubscribes, spam complaints and hard bounces in a webhook payload of the provider (the
   * parsed JSON body, or the raw body as a string). Authenticate the request first: this only
   * parses. Malformed or unrelated payloads give an empty list.
   */
  parseNotices(payload: unknown): PluginMailNotice[]
}

export type PluginMailContactsErrorCode =
  /** The address is missing or malformed */
  | 'E_CONTACTS_INVALID'
  /** The provider refused the call or could not be reached */
  | 'E_CONTACTS_DELIVERY'

/**
 * Refusal or failure of a `mailContacts` call.
 */
export class PluginMailContactsError extends Error {
  readonly code: PluginMailContactsErrorCode
  /** The provider was unreachable, timed out or answered 425, 429 or 5xx: the same call may work later */
  readonly retryable: boolean

  constructor(code: PluginMailContactsErrorCode, message: string, retryable = false) {
    super(message)
    this.name = 'PluginMailContactsError'
    this.code = code
    this.retryable = retryable
  }
}

/**
 * Plugin server registration context.
 */
export interface ServerPluginContext {
  pluginId: string
  manifest: PluginManifest
  routes: RoutesRegistrar
  hooks: HookListenerRegistry
  pluginState: PluginStateService
  entitlements: PluginEntitlementsService
  audit: PluginAuditService
  authTokens: PluginAuthTokensService
  authz: AuthzServiceContract
  db: TenantScopedDbClient
  jobs: JobsRegistrar
  http: PluginHttpService
  featurePolicy: PluginFeaturePolicyService
  billing: PluginBillingService
  core: CoreFacadeFactory | null
  /** Null unless the Tier C or main-app plugin was granted "core:db:platform" */
  platformDb: PluginPlatformDb | null
  /** Null unless the Tier C or main-app plugin was granted "core:service:mail:send" */
  mail: PluginMailService | null
  /** Null unless the Tier C or main-app plugin was granted "core:service:mail:contacts" */
  mailContacts: PluginMailContactsService | null
}

/**
 * Error thrown when a public route uses a service that needs a signed-in tenant member.
 */
export class PluginActorRequiredError extends Error {
  readonly code = 'E_PLUGIN_ACTOR_REQUIRED' as const
  readonly status = 403 as const
  readonly pluginId: string
  readonly service: string

  constructor(pluginId: string, service: string) {
    super(`Plugin service "${service}" needs a signed-in user and is not available on public routes`)
    this.name = 'PluginActorRequiredError'
    this.pluginId = pluginId
    this.service = service
  }

  toResponse(): { error: string; message: string } {
    return { error: this.code, message: this.message }
  }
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
