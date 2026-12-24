import { errors } from '@adonisjs/auth'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import type { Authenticators } from '@adonisjs/auth/types'
import { clearUserInfoCookie } from '#services/cookie_signing_service'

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
    try {
      await ctx.auth.authenticateUsing(options.guards, { loginRoute: this.redirectTo })
    } catch (error) {
      // The frontend cannot remove this httpOnly cookie itself when a session ends
      if (
        error instanceof errors.E_UNAUTHORIZED_ACCESS &&
        'user-info' in ctx.request.cookiesList()
      ) {
        clearUserInfoCookie(ctx.response)
      }
      throw error
    }
    return next()
  }
}
