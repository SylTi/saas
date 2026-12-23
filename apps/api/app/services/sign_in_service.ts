import type { HttpContext } from '@adonisjs/core/http'
import { hookRegistry } from '@saas/plugins-core'
import User from '#models/user'
import type { LoginMethod } from '#models/login_history'
import AuthService from '#services/auth_service'
import CookieSigningService, { clearUserInfoCookie } from '#services/cookie_signing_service'
import { AuditContext } from '#services/audit_context'
import { AUDIT_EVENT_TYPES } from '#constants/audit_events'
import { PENDING_MFA_KEY, getPendingMfa, type PendingMfa } from '#utils/pending_mfa'

const PENDING_MFA_LIFETIME_MS = 5 * 60 * 1000

/**
 * Last steps shared by every sign-in path.
 */
export default class SignInService {
  private authService = new AuthService()
  private cookieSigning = new CookieSigningService()

  /**
   * Create the authenticated session. All credentials must have been verified.
   *
   * The session is created after everything that can fail, so an error never
   * leaves the client signed in behind a failed response.
   *
   * @param method - First factor used
   */
  async complete(
    ctx: HttpContext,
    user: User,
    method: LoginMethod,
    mfaUsed: boolean
  ): Promise<void> {
    const { auth, request, response } = ctx
    const recordedMethod = mfaUsed ? 'mfa' : method

    await this.authService.recordLoginAttempt(
      user.id,
      recordedMethod,
      true,
      request.ip(),
      request.header('user-agent')
    )
    await this.cookieSigning.setUserInfoCookie(response, { role: user.role })
    ctx.session.forget(PENDING_MFA_KEY)
    await auth.use('web').login(user)

    const audit = new AuditContext(ctx)
    audit.emitWithActor(
      AUDIT_EVENT_TYPES.AUTH_LOGIN_SUCCESS,
      audit.createUserActor(user.id),
      { type: 'user', id: user.id },
      { mfaUsed, method }
    )
    hookRegistry
      .doAction('auth:logged_in', {
        userId: user.id,
        method: recordedMethod,
        tenantId: user.currentTenantId,
      })
      .catch(() => {})
  }

  /**
   * Remember that the first factor passed and that a second one is required.
   * Any session already open in this browser is closed.
   */
  async startMfaChallenge(ctx: HttpContext, user: User, method: LoginMethod): Promise<void> {
    await ctx.auth.use('web').logout()
    clearUserInfoCookie(ctx.response)

    ctx.session.put(PENDING_MFA_KEY, {
      userId: user.id,
      sessionVersion: user.sessionVersion ?? 0,
      method,
      expiresAt: Date.now() + PENDING_MFA_LIFETIME_MS,
    } satisfies PendingMfa)
  }

  /**
   * Get the sign-in waiting for a second factor, or null when there is none, when
   * it expired, or when the credentials of the user changed in the meantime.
   */
  async getMfaChallenge(ctx: HttpContext): Promise<{ user: User; method: LoginMethod } | null> {
    const pending = getPendingMfa(ctx)
    if (!pending || pending.expiresAt <= Date.now()) {
      return null
    }

    const user = await User.find(pending.userId)
    if (!user || user.sessionVersion !== pending.sessionVersion) {
      return null
    }

    return { user, method: pending.method }
  }
}
