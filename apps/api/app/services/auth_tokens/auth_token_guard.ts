import type { HttpContext } from '@adonisjs/core/http'
import { errors, symbols } from '@adonisjs/auth'
import type { AuthClientResponse, GuardContract } from '@adonisjs/auth/types'
import {
  pluginRegistry,
  type PluginAuthTokenRoute,
  type PluginRequestAuthToken,
} from '@saas/plugins-core'
import User from '#models/user'
import { authTokenService, parseTokenCredential } from './auth_token_service.js'
import { readTokenAuthorization } from './token_route_access.js'

/**
 * Authenticates a request with a plugin auth token whose kind declares `routes`
 * (docs/plugin-development.md, "API access with tokens"). Anything else answers 401.
 */
export class AuthTokenGuard implements GuardContract<User> {
  declare [symbols.GUARD_KNOWN_EVENTS]: {}

  readonly driverName = 'auth_tokens'
  user?: User
  /** The verified token behind the request */
  token?: PluginRequestAuthToken
  /** The routes its kind may call */
  routes: readonly PluginAuthTokenRoute[] = []
  isAuthenticated = false
  authenticationAttempted = false

  constructor(private ctx: HttpContext) {}

  getUserOrFail(): User {
    if (!this.user) throw this.#unauthorized()
    return this.user
  }

  async authenticate(): Promise<User> {
    if (this.authenticationAttempted) return this.getUserOrFail()
    this.authenticationAttempted = true

    const authorization = readTokenAuthorization(this.ctx.request.header('authorization'))
    const credential = authorization && parseTokenCredential(authorization.token)
    if (!authorization || !credential) throw this.#unauthorized()

    // Checks expiry, revocation and that the owner is still a member of the tenant
    const verified = await authTokenService.validateToken({
      tokenValue: authorization.token,
      expectedTenantId: credential.tenantId,
      requestIp: this.ctx.request.ip(),
      requestUserAgent: this.ctx.request.header('user-agent') ?? null,
    })
    if (!verified.valid) throw this.#unauthorized()

    const plugin = pluginRegistry.get(verified.pluginId)
    const kind =
      plugin?.status === 'active'
        ? plugin.manifest.authTokens?.kinds.find(({ id }) => id === verified.token.kind)
        : undefined
    if (!kind?.routes?.length) throw this.#unauthorized()
    if (authorization.scheme === 'basic' && !kind.basicAuth) throw this.#unauthorized()

    const user = await User.find(verified.userId)
    if (!user) throw this.#unauthorized()

    this.user = user
    this.token = {
      id: verified.token.id,
      pluginId: verified.pluginId,
      kind: verified.token.kind,
      tenantId: verified.tenantId,
      userId: verified.userId,
      scopes: verified.token.scopes,
    }
    this.routes = kind.routes
    this.isAuthenticated = true
    return user
  }

  async check(): Promise<boolean> {
    try {
      await this.authenticate()
      return true
    } catch (error) {
      if (error instanceof errors.E_UNAUTHORIZED_ACCESS) return false
      throw error
    }
  }

  async authenticateAsClient(): Promise<AuthClientResponse> {
    throw new Error('Auth tokens are issued through /api/v1/auth-tokens')
  }

  #unauthorized(): InstanceType<typeof errors.E_UNAUTHORIZED_ACCESS> {
    return new errors.E_UNAUTHORIZED_ACCESS('Unauthorized access', {
      guardDriverName: this.driverName,
    })
  }
}

declare module '@adonisjs/core/http' {
  interface HttpContext {
    /** Set by the auth middleware when an auth token authenticated the request */
    authToken?: PluginRequestAuthToken
  }
}
