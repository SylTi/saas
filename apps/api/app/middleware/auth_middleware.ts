import { errors } from '@adonisjs/auth'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import type { Authenticators } from '@adonisjs/auth/types'
import { clearUserInfoCookie } from '#services/cookie_signing_service'
import {
  authorizeTokenRoute,
  isTokenAuthorization,
  tokenRequired,
} from '#services/auth_tokens/token_route_access'

/**
 * Auth middleware is used authenticate HTTP requests and deny
 * access to unauthenticated users.
 */
export default class AuthMiddleware {
  /**
   * The URL to redirect to, when authentication fails
   */
  redirectTo = '/login'

  async handle(
    ctx: HttpContext,
    next: NextFn,
    options: {
      guards?: (keyof Authenticators)[]
    } = {}
  ): Promise<unknown> {
    // A token request is authenticated by its token only, never by the session
    const tokenRequest = isTokenAuthorization(ctx.request.header('authorization'))
    try {
      await ctx.auth.authenticateUsing(tokenRequest ? ['token'] : options.guards, {
        loginRoute: this.redirectTo,
      })
    } catch (error) {
      // authenticateUsing replaces the guard's error with its own, so the body is set here
      if (tokenRequest && error instanceof errors.E_UNAUTHORIZED_ACCESS) {
        return ctx.response.unauthorized(tokenRequired)
      }
      // The frontend cannot remove this httpOnly cookie itself when a session ends
      if (
        error instanceof errors.E_UNAUTHORIZED_ACCESS &&
        'user-info' in ctx.request.cookiesList()
      ) {
        clearUserInfoCookie(ctx.response)
      }
      throw error
    }
    if (tokenRequest) {
      const guard = ctx.auth.use('token')
      ctx.authToken = guard.token
      const refusal = authorizeTokenRoute(
        guard.token!,
        guard.routes,
        ctx.request.method(),
        ctx.route?.pattern,
        ctx.params
      )
      if (refusal) {
        return ctx.response.forbidden(refusal)
      }
    }
    return next()
  }
}
