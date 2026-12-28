/**
 * Routes Registrar
 *
 * Facade for plugin route registration.
 * Enforces route namespace and applies middleware defaults.
 *
 * Plugins MUST NOT access the raw router directly.
 */

import logger from '@adonisjs/core/services/logger'
import { errors as authErrors } from '@adonisjs/auth'
import type { HttpContext } from '@adonisjs/core/http'
import type router from '@adonisjs/core/services/router'
import type { MiddlewareFn } from '@adonisjs/core/types/http'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { hasTierCFeatures, type PluginManifest } from '@saas/plugins-core'
import { followNestedTransactions, settleDispatches } from '#utils/rls_transaction'
import { registerCsrfExemptRoute } from '#utils/csrf_exempt_routes'
import { isTokenAuthorization, tokenRequired } from '#services/auth_tokens/token_route_access'
import { TENANT_ROLES, type TenantRole } from '#constants/roles'
import { pluginCapabilityService } from './plugin_capability_service.js'

// Middleware collection type
type MiddlewareCollection = Awaited<typeof import('#start/kernel')>['middleware']
type MiddlewareEntry = ReturnType<MiddlewareCollection[keyof MiddlewareCollection]>
type RouteMiddleware = MiddlewareEntry | MiddlewareFn

// Cache for lazily loaded middleware collection
let cachedMiddleware: MiddlewareCollection | null = null

export type TrustedPluginRequestScope = {
  tenantId: number
  actorUserId: number
  actorRole: string | undefined
  requestIp: string | null
  requestUserAgent: string | null
}

/** App administrator calling an `admin` route, which has no tenant */
export type TrustedPluginAdminScope = Omit<TrustedPluginRequestScope, 'tenantId' | 'actorRole'>

const trustedPluginRequestScopes = new WeakMap<object, TrustedPluginRequestScope>()
/** Tenant of each plugin request, public tenant routes included */
const trustedPluginTenants = new WeakMap<object, number>()
const trustedPluginAdmins = new WeakMap<object, TrustedPluginAdminScope>()
/** Contexts whose handler still runs: a client that disconnects does not end their trust */
const runningPluginHandlers = new WeakSet<object>()
/** Contexts whose response ended while their handler ran */
const endedPluginResponses = new WeakSet<object>()

type PluginAwareHttpContext = HttpContext & {
  tenant?: { id?: number; membership?: { role?: string } }
  auth?: { user?: { id?: number } }
  request: HttpContext['request'] & {
    ip?: () => string | null | undefined
    header?: (name: string) => string | null | undefined
  }
  response?: {
    response?: {
      once?: (event: 'finish' | 'close', listener: () => void) => void
    }
  }
}

/** `admin`: the route's middleware checked that the user is an app administrator */
function captureTrustedPluginRequestScope(ctx: HttpContext, admin: boolean): void {
  const pluginCtx = ctx as PluginAwareHttpContext
  const tenantId = pluginCtx.tenant?.id
  const actorUserId = pluginCtx.auth?.user?.id

  const requestTenantId = tenantId ?? pluginCtx.plugin?.tenantId
  if (typeof requestTenantId === 'number') {
    trustedPluginTenants.set(ctx, requestTenantId)
    forgetTrustWhenSent(pluginCtx)
  }

  if (typeof actorUserId !== 'number') {
    return
  }
  if (admin) {
    trustedPluginAdmins.set(ctx, { actorUserId, ...requestClient(pluginCtx) })
    forgetTrustWhenSent(pluginCtx)
  } else if (typeof tenantId === 'number') {
    trustedPluginRequestScopes.set(ctx, {
      tenantId,
      actorUserId,
      actorRole: pluginCtx.tenant?.membership?.role,
      ...requestClient(pluginCtx),
    })
  }
}

function requestClient(
  ctx: PluginAwareHttpContext
): Pick<TrustedPluginRequestScope, 'requestIp' | 'requestUserAgent'> {
  return {
    requestIp: typeof ctx.request.ip === 'function' ? (ctx.request.ip() ?? null) : null,
    requestUserAgent:
      typeof ctx.request.header === 'function' ? (ctx.request.header('user-agent') ?? null) : null,
  }
}

function forgetTrust(ctx: object): void {
  trustedPluginRequestScopes.delete(ctx)
  trustedPluginTenants.delete(ctx)
  trustedPluginAdmins.delete(ctx)
}

/** Once the response ends, or the handler, when the client left before it ended */
function forgetTrustWhenSent(ctx: PluginAwareHttpContext): void {
  const response = ctx.response?.response
  if (response && typeof response.once === 'function') {
    const cleanup = (): void => {
      if (runningPluginHandlers.has(ctx)) endedPluginResponses.add(ctx)
      else forgetTrust(ctx)
    }
    response.once('finish', cleanup)
    response.once('close', cleanup)
  }
}

export function getTrustedPluginRequestScope(ctx: unknown): TrustedPluginRequestScope | null {
  if (typeof ctx !== 'object' || ctx === null) {
    return null
  }
  return trustedPluginRequestScopes.get(resolveHostContext(ctx)) ?? null
}

/** App administrator of an `admin` route context the host issued, or null */
export function getTrustedPluginAdminScope(ctx: unknown): TrustedPluginAdminScope | null {
  if (typeof ctx !== 'object' || ctx === null) {
    return null
  }
  return trustedPluginAdmins.get(resolveHostContext(ctx)) ?? null
}

/**
 * Tenant of a context the host issued, or null. Unlike the request scope, it is also known on
 * public tenant routes, which have no acting user.
 */
export function getTrustedPluginTenantId(ctx: unknown): number | null {
  if (typeof ctx !== 'object' || ctx === null) {
    return null
  }
  return trustedPluginTenants.get(resolveHostContext(ctx)) ?? null
}

/**
 * Mark the context the host built for a job run as acting for a tenant, without a user.
 */
export function trustPluginJobContext(ctx: object, tenantId: number): void {
  trustedPluginTenants.set(ctx, tenantId)
}

/** Host context behind each guarded context handed to a plugin. */
const hostContexts = new WeakMap<object, object>()

/**
 * Get the host context behind the one a plugin handler received.
 */
export function resolveHostContext<T extends object>(ctx: T): T {
  return (hostContexts.get(ctx) as T | undefined) ?? ctx
}

/**
 * Context handed to a plugin route or job handler. Without a database capability, reading the
 * tenant transaction from it is refused.
 */
export function createPluginContext<T extends { tenantDb?: unknown }>(ctx: T, pluginId: string): T {
  if (pluginCapabilityService.canAccessDatabase(pluginId)) {
    const tenantId = getTrustedPluginTenantId(ctx)
    if (tenantId !== null && ctx.tenantDb) {
      followNestedTransactions(ctx.tenantDb as TransactionClientContract, tenantId)
    }
    return ctx
  }

  const guardedContext = new Proxy(ctx, {
    get(target, property): unknown {
      if (property === 'tenantDb' || property === 'authDb') {
        pluginCapabilityService.requireCapability(pluginId, 'app:db:read')
      }
      return Reflect.get(target, property, target)
    },
  })
  hostContexts.set(guardedContext, ctx)
  return guardedContext
}

/**
 * Lazily get the middleware collection from kernel.
 * This avoids circular dependency issues during boot.
 */
async function getMiddlewareCollection(): Promise<MiddlewareCollection> {
  if (!cachedMiddleware) {
    const kernel = await import('#start/kernel')
    cachedMiddleware = kernel.middleware
  }
  return cachedMiddleware
}

/**
 * Route handler type.
 */
export type RouteHandler = (ctx: HttpContext) => Promise<void> | void

const TENANT_ROLE_VALUES: ReadonlySet<string> = new Set(Object.values(TENANT_ROLES))

export type RouteOptions = {
  middleware?: RouteMiddleware[]
  requiredFeatures?: string[]
  /** Private routes only: tenant roles allowed to call the route */
  roles?: TenantRole[]
  public?: boolean
  /**
   * Public routes only: serve the route without resolving a tenant. The handler
   * gets no plugin state and must check any tenant it derives itself.
   */
  tenantless?: boolean
  /** Private routes only: `WWW-Authenticate` header of the route's 401 answers, or its source */
  challenge?: string | (() => string | null)
  /** Private routes only: refuse every request without an auth token, sessions included */
  tokenOnly?: boolean
  /** Tier C and main-app, under `/admin/`: app administrators only, without a tenant */
  admin?: boolean
}

type RouteRegistrationOptions = RouteOptions | RouteMiddleware[]

/**
 * Route definition.
 */
export interface RouteDefinition {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete'
  path: string
  handler: RouteHandler
  middleware?: RouteMiddleware[]
  requiredFeatures?: string[]
}

/**
 * Registered route info.
 */
export interface RegisteredRoute {
  pluginId: string
  method: string
  fullPath: string
  registeredAt: Date
}

type PreparedRoute = {
  method: RouteDefinition['method']
  fullPath: string
  handler: RouteHandler
  options: RouteOptions
}

/** Document names under /.well-known and the plugin that serves each */
const wellKnownOwners = new Map<string, string>()

const ONE_LINE = /^[^\r\n]+$/

/**
 * Add `WWW-Authenticate` to the 401 answers of a route, those of the auth middleware included.
 */
function challengeUnauthorized(challenge: NonNullable<RouteOptions['challenge']>): MiddlewareFn {
  const setHeader = (response: HttpContext['response']): void => {
    const value = typeof challenge === 'function' ? challenge() : challenge
    if (typeof value === 'string' && ONE_LINE.test(value)) {
      response.header('WWW-Authenticate', value)
    }
  }
  return async (ctx, next) => {
    try {
      await next()
    } catch (error) {
      if (error instanceof authErrors.E_UNAUTHORIZED_ACCESS) {
        setHeader(ctx.response)
      }
      throw error
    }
    if (ctx.response.getStatus() === 401) {
      setHeader(ctx.response)
    }
  }
}

/**
 * Refuse a request without an auth token before the auth middleware, so a session cookie never
 * authenticates the route. That is what makes the route safe to exempt from CSRF.
 */
const requireToken: MiddlewareFn = async (ctx, next) => {
  if (!isTokenAuthorization(ctx.request.header('authorization'))) {
    return ctx.response.unauthorized(tokenRequired)
  }
  await next()
}

/**
 * Routes Registrar for plugin route registration.
 *
 * Routes are only collected while the plugin registers. The host mounts them with
 * commit(), so a plugin that fails half-way never reaches the router.
 */
export class RoutesRegistrar {
  private pluginId: string
  private router: typeof router
  private prefix: string
  private declaredFeatures: ReadonlySet<string>
  private declaredWellKnown: ReadonlySet<string>
  private tierCFeatures: boolean
  private registeredRoutes: RegisteredRoute[] = []
  private pendingRoutes: Promise<PreparedRoute>[] = []
  private committed = false

  constructor(
    pluginId: string,
    routerInstance: typeof router,
    prefix?: string,
    manifest?: PluginManifest
  ) {
    this.pluginId = pluginId
    this.router = routerInstance
    this.prefix = prefix || `/api/v1/apps/${pluginId}`
    this.declaredFeatures = new Set(Object.keys(manifest?.features ?? {}))
    this.tierCFeatures = manifest !== undefined && hasTierCFeatures(manifest.tier)
    this.declaredWellKnown = new Set(this.tierCFeatures ? (manifest?.wellKnown ?? []) : [])
  }

  /**
   * Register a GET route.
   */
  get(path: string, handler: RouteHandler, options?: RouteRegistrationOptions): Promise<void> {
    return this.registerRoute('get', path, handler, options)
  }

  /**
   * Register a POST route.
   */
  post(path: string, handler: RouteHandler, options?: RouteRegistrationOptions): Promise<void> {
    return this.registerRoute('post', path, handler, options)
  }

  /**
   * Register a PUT route.
   */
  put(path: string, handler: RouteHandler, options?: RouteRegistrationOptions): Promise<void> {
    return this.registerRoute('put', path, handler, options)
  }

  /**
   * Register a PATCH route.
   */
  patch(path: string, handler: RouteHandler, options?: RouteRegistrationOptions): Promise<void> {
    return this.registerRoute('patch', path, handler, options)
  }

  /**
   * Register a DELETE route.
   */
  delete(path: string, handler: RouteHandler, options?: RouteRegistrationOptions): Promise<void> {
    return this.registerRoute('delete', path, handler, options)
  }

  /**
   * Serve a document declared in the manifest's `wellKnown` at `/.well-known/{name}` and below.
   */
  wellKnown(name: string, handler: RouteHandler): Promise<void> {
    const prepare = async (fullPath: string): Promise<PreparedRoute> => {
      if (this.committed) {
        throw new Error(
          `Plugin "${this.pluginId}" registered /.well-known/${name} after register() completed`
        )
      }
      if (!this.declaredWellKnown.has(name)) {
        throw new Error(
          `Plugin "${this.pluginId}" serves /.well-known/${name} without declaring it in wellKnown`
        )
      }
      const owner = wellKnownOwners.get(name)
      if (owner !== undefined && owner !== this.pluginId) {
        throw new Error(`/.well-known/${name} is already served by plugin "${owner}"`)
      }
      return { method: 'get', fullPath, handler, options: { public: true, tenantless: true } }
    }
    const registration = Promise.all([
      this.enqueue(prepare(`/.well-known/${name}`)),
      this.enqueue(prepare(`/.well-known/${name}/*`)),
    ]).then(() => {})
    // Reported by commit(), like the other registrations
    registration.catch(() => {})
    return registration
  }

  /**
   * Get all registered routes for this plugin.
   */
  getRegisteredRoutes(): RegisteredRoute[] {
    return [...this.registeredRoutes]
  }

  /**
   * Mount the collected routes. Called by the host once the plugin has registered.
   * Rejects with the first invalid registration, including ones the plugin did not await.
   */
  async commit(): Promise<void> {
    const routes: PreparedRoute[] = []
    while (routes.length < this.pendingRoutes.length) {
      routes.push(await this.pendingRoutes[routes.length])
      if (routes.length === this.pendingRoutes.length) {
        // A registration chain the plugin did not await queues its next route now
        await new Promise((resolve) => setImmediate(resolve))
      }
    }
    this.committed = true

    if (routes.length === 0) {
      return
    }

    // Lazy loaded to avoid circular deps
    const middleware = await getMiddlewareCollection()
    const throttles = await import('#start/limiter_plugins')
    for (const route of routes) {
      this.mountRoute(route, middleware, throttles)
    }
  }

  /**
   * Internal route registration.
   */
  private registerRoute(
    method: RouteDefinition['method'],
    path: string,
    handler: RouteHandler,
    options?: RouteRegistrationOptions
  ): Promise<void> {
    return this.enqueue(this.prepareRoute(method, path, handler, options))
  }

  private enqueue(preparation: Promise<PreparedRoute>): Promise<void> {
    // Plugins may not await registrations, so a failure must never be an unhandled
    // rejection. commit() reports it; after commit() nobody would, so log it.
    const registration = preparation.then(() => {})
    const isLate = this.committed
    registration.catch((error) => {
      if (isLate) {
        logger.error({ err: error }, '[RoutesRegistrar] Route registration failed')
      }
    })

    this.pendingRoutes.push(preparation)
    return registration
  }

  private async prepareRoute(
    method: RouteDefinition['method'],
    path: string,
    handler: RouteHandler,
    options?: RouteRegistrationOptions
  ): Promise<PreparedRoute> {
    // Ensure path starts with /
    const normalizedPath = path.startsWith('/') ? path : `/${path}`
    if (this.committed) {
      throw new Error(
        `Plugin "${this.pluginId}" registered route "${normalizedPath}" after register() completed`
      )
    }

    const normalizedOptions = this.normalizeOptions(options)
    if (normalizedOptions.public && !normalizedPath.startsWith('/public/')) {
      throw new Error(
        `Plugin "${this.pluginId}" public route "${normalizedPath}" must be under "/public/"`
      )
    }
    if (
      normalizedOptions.tenantless &&
      (!normalizedOptions.public || normalizedOptions.requiredFeatures?.length)
    ) {
      throw new Error(
        `Plugin "${this.pluginId}" tenantless route "${normalizedPath}" must be public ` +
          `and cannot require features`
      )
    }
    if (normalizedOptions.public && normalizedOptions.roles?.length) {
      throw new Error(
        `Plugin "${this.pluginId}" public route "${normalizedPath}" cannot require roles`
      )
    }
    if (normalizedOptions.challenge !== undefined) {
      const { challenge } = normalizedOptions
      if (
        normalizedOptions.public ||
        (typeof challenge !== 'function' &&
          (typeof challenge !== 'string' || !ONE_LINE.test(challenge)))
      ) {
        throw new Error(
          `Plugin "${this.pluginId}" route "${normalizedPath}": challenge must be a one-line ` +
            `header value or a function, on a private route`
        )
      }
    }

    if (normalizedOptions.tokenOnly && normalizedOptions.public) {
      throw new Error(
        `Plugin "${this.pluginId}" public route "${normalizedPath}" cannot be tokenOnly`
      )
    }
    if (normalizedOptions.admin) {
      this.assertAdminRoute(normalizedPath, normalizedOptions)
    }

    return {
      method,
      fullPath: `${this.prefix}${normalizedPath}`,
      handler,
      options: normalizedOptions,
    }
  }

  private mountRoute(
    { method, fullPath, handler, options }: PreparedRoute,
    middleware: MiddlewareCollection,
    throttles: typeof import('#start/limiter_plugins')
  ): void {
    const pluginId = this.pluginId

    // NOTE: ctx.plugin is fully set by pluginEnforcement middleware with:
    // - id: the validated pluginId
    // - manifest: from plugin registry
    // - state: from database (tenant-specific)
    // - grantedCapabilities: from registry
    // We don't modify ctx.plugin here - the middleware handles it securely.
    const wrappedHandler: RouteHandler = async (ctx: HttpContext) => {
      captureTrustedPluginRequestScope(ctx, options.admin === true)
      runningPluginHandlers.add(ctx)
      try {
        await handler(createPluginContext(ctx, pluginId))
        await settleDispatches(ctx.tenantDb)
      } finally {
        runningPluginHandlers.delete(ctx)
        if (endedPluginResponses.delete(ctx)) forgetTrust(ctx)
      }
    }
    const route = this.router[method](fullPath, wrappedHandler)

    // Apply default middleware (rate limit, auth, tenant, plugin enforcement)
    // Use the middleware collection functions which properly resolve the middleware
    const defaultMiddleware: RouteMiddleware[] = options.public
      ? [
          throttles.pluginPublicThrottle,
          middleware.pluginPublicEnforcement({
            guards: [pluginId],
            requiredFeatures: options.requiredFeatures,
            tenantless: options.tenantless,
          }),
        ]
      : [
          middleware.auth(),
          throttles.pluginThrottle,
          middleware.tenant(),
          middleware.pluginEnforcement({
            guards: [pluginId],
            requiredFeatures: options.requiredFeatures,
            roles: options.roles,
          }),
        ]
    // The administrators of the app, whatever their tenant: no tenant is resolved, and the
    // enforcement only checks that the plugin is active
    const adminMiddleware: RouteMiddleware[] = [
      middleware.auth(),
      throttles.pluginThrottle,
      middleware.admin(),
      middleware.pluginPublicEnforcement({ guards: [pluginId], tenantless: true }),
    ]
    const challenge = options.challenge ? [challengeUnauthorized(options.challenge)] : []
    const tokenOnly = options.tokenOnly ? [requireToken] : []
    route.use([
      ...challenge,
      ...tokenOnly,
      ...(options.admin ? adminMiddleware : defaultMiddleware),
      ...(options.middleware || []),
    ])
    if (options.public || options.tokenOnly) {
      // No session user reaches a public or token-only route, so a CSRF token protects nothing
      // there, and the callers (other servers, OAuth clients, embedded forms) cannot send one
      registerCsrfExemptRoute(fullPath, method)
    }
    if (fullPath.startsWith('/.well-known/')) {
      wellKnownOwners.set(fullPath.split('/')[2], pluginId)
    }

    // Track registered route
    this.registeredRoutes.push({
      pluginId,
      method: method.toUpperCase(),
      fullPath,
      registeredAt: new Date(),
    })

    logger.info(
      `[RoutesRegistrar] Registered ${method.toUpperCase()} ${fullPath} for plugin ${pluginId}`
    )
  }

  private normalizeOptions(options: RouteRegistrationOptions | undefined): RouteOptions {
    if (Array.isArray(options)) {
      return { middleware: options, requiredFeatures: [] }
    }

    const requiredFeatures = (options?.requiredFeatures ?? []).map((featureId) => featureId.trim())
    const invalidFeatureId = requiredFeatures.find((featureId) => featureId.length === 0)
    if (invalidFeatureId !== undefined) {
      throw new Error(`Plugin "${this.pluginId}" declared an empty required feature ID`)
    }

    for (const featureId of requiredFeatures) {
      if (!this.declaredFeatures.has(featureId)) {
        throw new Error(
          `Plugin "${this.pluginId}" route requires undeclared feature "${featureId}". ` +
            `Add it to manifest.features first.`
        )
      }
    }

    const roles = options?.roles ?? []
    const invalidRole = roles.find((role) => !TENANT_ROLE_VALUES.has(role))
    if (invalidRole !== undefined) {
      throw new Error(`Plugin "${this.pluginId}" route requires unknown role "${invalidRole}"`)
    }

    return {
      middleware: options?.middleware ?? [],
      requiredFeatures,
      roles,
      public: options?.public ?? false,
      tenantless: options?.tenantless ?? false,
      challenge: options?.challenge,
      tokenOnly: options?.tokenOnly ?? false,
      admin: options?.admin ?? false,
    }
  }

  /** An admin route: Tier C or main-app, under /admin/, and no option of the tenant routes */
  private assertAdminRoute(path: string, options: RouteOptions): void {
    if (!this.tierCFeatures) {
      throw new Error(
        `Plugin "${this.pluginId}" route "${path}": only Tier C and main-app plugins can declare admin routes`
      )
    }
    if (!path.startsWith('/admin/')) {
      throw new Error(`Plugin "${this.pluginId}" admin route "${path}" must be under "/admin/"`)
    }
    if (
      options.public ||
      options.tenantless ||
      options.tokenOnly ||
      options.challenge !== undefined ||
      options.roles?.length ||
      options.requiredFeatures?.length
    ) {
      throw new Error(
        `Plugin "${this.pluginId}" admin route "${path}" cannot be public, tenantless or ` +
          `tokenOnly, nor have a challenge, roles or required features`
      )
    }
  }
}

/**
 * Factory function to create a routes registrar for a plugin.
 */
export function createRoutesRegistrar(
  pluginId: string,
  routerInstance: typeof router,
  prefix?: string,
  manifest?: PluginManifest
): RoutesRegistrar {
  return new RoutesRegistrar(pluginId, routerInstance, prefix, manifest)
}
