import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import { errors } from '@adonisjs/auth'
import {
  registerValidator,
  loginValidator,
  forgotPasswordValidator,
  resetPasswordValidator,
  updateProfileValidator,
  changePasswordValidator,
  verifyMfaValidator,
} from '#validators/auth'
import AuthService from '#services/auth_service'
import MailService from '#services/mail_service'
import MfaService from '#services/mfa_service'
import { hasRecentSignIn } from '#services/session_user_provider'
import SignInService from '#services/sign_in_service'
import { signInPolicy } from '#services/sign_in_policy'
import { clearUserInfoCookie } from '#services/cookie_signing_service'
import { createPersonalTenant } from '#services/personal_tenant'
import { isPlaceholderEmail } from '#utils/email'
import Tenant from '#models/tenant'
import SubscriptionTier from '#models/subscription_tier'
import type User from '#models/user'
import type { LoginMethod } from '#models/login_history'
import { AuditContext } from '#services/audit_context'
import { countPasswordResetMail } from '#start/limiter'
import { AUDIT_EVENT_TYPES } from '#constants/audit_events'
import { serializeTier } from '#services/subscription_tier_serializer'
import { systemOps } from '#services/system_operation_service'
import { resolveTenantSubscription } from '#services/tenant_subscription_resolver'
import { hookRegistry } from '@saas/plugins-core'
import type { RegisterResponseDTO } from '@saas/shared'
import {
  invitationService,
  InvitationRefusedError,
  type InvitationRefusal,
} from '#services/invitation_service'

/**
 * Responses that must not reveal whether an email is registered take at least
 * this long, whichever branch produced them.
 */
const UNIFORM_RESPONSE_MS = 600

async function waitForUniformResponse(startedAt: number): Promise<void> {
  const remaining = UNIFORM_RESPONSE_MS - (Date.now() - startedAt)
  if (remaining > 0) {
    await new Promise((resolve) => setTimeout(resolve, remaining))
  }
}

function isDuplicateEmailError(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    error.code === '23505' &&
    'constraint' in error &&
    String(error.constraint).includes('email')
  )
}

/**
 * How registration reports an invitation that cannot be used. Without a message of its own,
 * a refusal keeps the one of the error.
 */
const REGISTER_REFUSALS: Record<InvitationRefusal, { error: string; message?: string }> = {
  NOT_FOUND: { error: 'InvalidInvitation', message: 'Invalid invitation token' },
  NOT_PENDING: { error: 'InvalidInvitation' },
  EXPIRED: { error: 'InvalidInvitation' },
  EMAIL_MISMATCH: {
    error: 'EmailMismatch',
    message: 'Your email does not match the invitation email',
  },
  LIMIT_REACHED: { error: 'LimitReached' },
}

export default class AuthController {
  private authService = new AuthService()
  private mailService = new MailService()
  private mfaService = new MfaService()
  private signIn = new SignInService()

  /**
   * Get effective tier of the user's current tenant (tenant is the billing unit)
   */
  private async getEffectiveTier(user: User): Promise<SubscriptionTier> {
    if (!user.currentTenantId) {
      return SubscriptionTier.getDefaultTier()
    }
    const { tier } = await resolveTenantSubscription(user.currentTenantId, user.id)
    return tier
  }

  /**
   * Register a new user
   * POST /api/v1/auth/register
   *
   * Creates a personal tenant for every new user.
   * Security: Returns generic response to prevent user enumeration.
   * Generic responses take a uniform time to prevent timing-based attacks.
   *
   * Uses system RLS context for invitation use and tenant/membership creation
   * since this is a public endpoint without authenticated user context.
   */
  async register(ctx: HttpContext): Promise<void> {
    const { request, response } = ctx
    const audit = new AuditContext(ctx)
    const startedAt = Date.now()
    const data = await request.validateUsing(registerValidator)

    // Check if email already exists - but don't reveal this to the user
    // User table doesn't have RLS, so no system context needed
    const existingUser = await this.authService.findByEmail(data.email)
    if (existingUser) {
      await this.authService.hashDecoyPassword(data.password)
      return this.sendGenericRegisterResponse(ctx, startedAt)
    }

    // Create the user, personal tenant and memberships in one transaction: an account
    // without a tenant is unusable and could not be registered again. An invitation that
    // cannot be used rolls everything back, so the person can register again without it.
    // Uses system context because tenants and tenant_memberships have RLS
    const createAccount = systemOps.withSystemContext(async (trx) => {
      const locked = data.invitationToken
        ? await invitationService.lockUsable(data.invitationToken, data.email, trx)
        : null

      const { user, verificationToken } = await this.authService.register(data, trx)

      const newPersonalTenant = await createPersonalTenant(
        user,
        user.fullName || user.email.split('@')[0],
        trx
      )

      // Join the inviting tenant, which becomes the current one
      let joined: { id: number; name: string; slug: string; role: string } | null = null
      if (locked) {
        await invitationService.join(locked, user, trx)
        const { tenant, invitation } = locked
        joined = { id: tenant.id, name: tenant.name, slug: tenant.slug, role: invitation.role }
      }

      return { user, verificationToken, personalTenant: newPersonalTenant, joinedTenant: joined }
    })

    const account = await createAccount.catch((error: unknown) => {
      if (isDuplicateEmailError(error)) return null
      if (error instanceof InvitationRefusedError) return error
      throw error
    })
    if (account instanceof InvitationRefusedError) {
      response.badRequest({ message: account.message, ...REGISTER_REFUSALS[account.reason] })
      return
    }
    if (!account) {
      // A simultaneous registration for the same email won
      return this.sendGenericRegisterResponse(ctx, startedAt)
    }
    const { user, verificationToken, personalTenant, joinedTenant } = account

    // Send verification email (non-blocking, don't fail registration if email fails)
    this.mailService
      .sendVerificationEmail(user.email, verificationToken, user.fullName ?? undefined)
      .catch((err) => logger.error({ err }, 'Failed to send verification email'))

    // Emit plugin hooks for personal tenant creation and registration
    void hookRegistry.doAction('team:created', {
      tenantId: personalTenant.id,
      ownerId: user.id,
      type: 'personal',
    })
    void hookRegistry.doAction('auth:registered', {
      userId: user.id,
      email: user.email,
      tenantId: personalTenant.id,
    })

    // For new registrations with invitation, we can be more specific
    // since the invitation token already proves the user was invited
    if (joinedTenant) {
      void hookRegistry.doAction('team:member_added', {
        tenantId: joinedTenant.id,
        userId: user.id,
        role: joinedTenant.role,
      })

      // Emit audit event for registration with invitation
      audit.emitWithActor(
        AUDIT_EVENT_TYPES.AUTH_REGISTER,
        audit.createUserActor(user.id),
        { type: 'user', id: user.id },
        { joinedTenantId: joinedTenant.id }
      )

      response.created({
        data: {
          id: user.id,
          email: user.email,
          fullName: user.fullName,
          role: user.role,
          currentTenantId: user.currentTenantId,
          personalTenantId: personalTenant.id,
          joinedTenant,
          emailVerified: user.emailVerified,
        } satisfies RegisterResponseDTO,
        message: `Registration successful. You have been added to tenant "${joinedTenant.name}".`,
      })
      return
    }

    // Emit audit event for successful registration
    audit.emitWithActor(AUDIT_EVENT_TYPES.AUTH_REGISTER, audit.createUserActor(user.id), {
      type: 'user',
      id: user.id,
    })

    return this.sendGenericRegisterResponse(ctx, startedAt)
  }

  /**
   * Same response whether or not the email was already registered, to prevent
   * enumeration
   */
  private async sendGenericRegisterResponse(
    { response }: HttpContext,
    startedAt: number
  ): Promise<void> {
    await waitForUniformResponse(startedAt)
    response.created({
      message: 'Registration initiated. Please check your email to verify your account.',
    })
  }

  /**
   * Login user
   * POST /api/v1/auth/login
   */
  async login(ctx: HttpContext): Promise<void> {
    const { request, response } = ctx
    const { email, password, mfaCode } = await request.validateUsing(loginValidator)

    let credentials: Awaited<ReturnType<AuthService['login']>>
    try {
      credentials = await this.authService.login(email, password)
    } catch (error) {
      if (!(error instanceof errors.E_INVALID_CREDENTIALS)) {
        throw error
      }
      await this.reportInvalidCredentials(ctx, email)
      response.unauthorized({
        error: 'InvalidCredentials',
        message: 'Invalid email or password',
      })
      return
    }

    const { user, requiresMfa } = credentials
    if (await this.isSignInDenied(ctx, user, 'password')) {
      return
    }

    if (requiresMfa) {
      if (!mfaCode) {
        response.ok({
          data: { requiresMfa: true },
          message: 'MFA code required',
        })
        return
      }
      if (!(await this.isMfaCodeAccepted(ctx, user, mfaCode))) {
        return
      }
    }

    await this.finishSignIn(ctx, user, 'password', requiresMfa)
  }

  /**
   * Complete a sign-in that is waiting for a second factor (after OAuth)
   * POST /api/v1/auth/mfa/challenge
   */
  async mfaChallenge(ctx: HttpContext): Promise<void> {
    const { request, response } = ctx
    const { code } = await request.validateUsing(verifyMfaValidator)

    const challenge = await this.signIn.getMfaChallenge(ctx)
    if (!challenge) {
      response.unauthorized({
        error: 'MfaChallengeExpired',
        message: 'Your sign-in has expired. Please sign in again.',
      })
      return
    }

    const { user, method } = challenge
    if (await this.isSignInDenied(ctx, user, method)) {
      return
    }
    if (!(await this.isMfaCodeAccepted(ctx, user, code))) {
      return
    }

    await this.finishSignIn(ctx, user, method, true)
  }

  /**
   * Record a failed password login
   */
  private async reportInvalidCredentials(ctx: HttpContext, email: string): Promise<void> {
    const { request } = ctx
    const audit = new AuditContext(ctx)
    const user = await this.authService.findByEmail(email)

    if (!user) {
      // Emit audit event for failed login with unknown user
      audit.emit(AUDIT_EVENT_TYPES.AUTH_LOGIN_FAILURE, undefined, {
        reason: 'user_not_found',
      })
      return
    }

    // Not awaited: the extra write would tell a registered email from an unknown one
    this.authService
      .recordLoginAttempt(
        user.id,
        'password',
        false,
        request.ip(),
        request.header('user-agent'),
        'Invalid credentials'
      )
      .catch((err) => logger.error({ err }, 'Failed to record login attempt'))

    // Emit audit event for failed login
    audit.emitWithActor(
      AUDIT_EVENT_TYPES.AUTH_LOGIN_FAILURE,
      audit.createUserActor(user.id),
      { type: 'user', id: user.id },
      { reason: 'invalid_credentials' }
    )
  }

  /**
   * Ask the sign-in policy, and send the refusal when it denies the sign-in.
   * A policy that fails to answer throws, which refuses the sign-in as well.
   */
  private async isSignInDenied(
    { response }: HttpContext,
    user: User,
    method: LoginMethod
  ): Promise<boolean> {
    const denial = await signInPolicy.check({ user, method })
    if (!denial) {
      return false
    }

    response.forbidden({ ...denial.details, error: denial.error, message: denial.message })
    return true
  }

  /**
   * Verify the second factor, and send the refusal when the code is invalid
   */
  private async isMfaCodeAccepted(ctx: HttpContext, user: User, code: string): Promise<boolean> {
    const { request, response } = ctx

    if (await this.mfaService.verifyUserMfa(user, code)) {
      void hookRegistry.doAction('auth:mfa_verified', { userId: user.id })
      return true
    }

    await this.authService.recordLoginAttempt(
      user.id,
      'mfa',
      false,
      request.ip(),
      request.header('user-agent'),
      'Invalid MFA code'
    )

    // Emit audit event for failed MFA
    const audit = new AuditContext(ctx)
    audit.emitWithActor(
      AUDIT_EVENT_TYPES.AUTH_LOGIN_FAILURE,
      audit.createUserActor(user.id),
      { type: 'user', id: user.id },
      { reason: 'invalid_mfa_code' }
    )

    response.unauthorized({
      error: 'InvalidMfaCode',
      message: 'Invalid MFA code',
    })
    return false
  }

  /**
   * Create the session and send the signed-in user
   */
  private async finishSignIn(
    ctx: HttpContext,
    user: User,
    method: LoginMethod,
    mfaUsed: boolean
  ): Promise<void> {
    // Loaded first: a failure here must not leave a session behind
    const data = await this.serializeCurrentUser(user)
    await this.signIn.complete(ctx, user, method, mfaUsed)

    ctx.response.ok({ data, message: 'Login successful' })
  }

  /**
   * Signed-in user as returned by login and /auth/me
   */
  private async serializeCurrentUser(user: User): Promise<Record<string, unknown>> {
    const currentTenantId = user.currentTenantId
    // No RLS context is set during sign-in, and tenants are only visible to their members
    const currentTenant = currentTenantId
      ? await systemOps.withTenantContext(
          currentTenantId,
          (trx) => Tenant.find(currentTenantId, { client: trx }),
          user.id
        )
      : null

    const effectiveTier = await this.getEffectiveTier(user)

    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      currentTenantId: user.currentTenantId,
      currentTenant: currentTenant
        ? {
            id: currentTenant.id,
            name: currentTenant.name,
            slug: currentTenant.slug,
            type: currentTenant.type,
            balance: currentTenant.balance,
            balanceCurrency: currentTenant.balanceCurrency,
          }
        : null,
      effectiveSubscriptionTier: serializeTier(effectiveTier),
      emailVerified: user.emailVerified,
      hasPlaceholderEmail: isPlaceholderEmail(user.email),
      mfaEnabled: user.mfaEnabled,
      avatarUrl: user.avatarUrl,
      createdAt: user.createdAt.toISO(),
      updatedAt: user.updatedAt?.toISO() ?? null,
    }
  }

  /**
   * Logout user
   * POST /api/v1/auth/logout
   */
  async logout(ctx: HttpContext): Promise<void> {
    const { response, auth } = ctx
    const audit = new AuditContext(ctx)
    const userId = auth.user?.id

    await auth.use('web').logout()

    // Clear the user info cookie
    clearUserInfoCookie(response)

    // Emit audit event for logout
    if (userId) {
      audit.emitWithActor(AUDIT_EVENT_TYPES.AUTH_LOGOUT, audit.createUserActor(userId), {
        type: 'user',
        id: userId,
      })
      void hookRegistry.doAction('auth:logged_out', { userId })
    }

    response.ok({
      message: 'Logout successful',
    })
  }

  /**
   * Sign out on every device, this one included
   * POST /api/v1/auth/logout-all
   */
  async logoutAll(ctx: HttpContext): Promise<void> {
    const user = ctx.auth.user!
    user.revokeSessions()
    await user.save()

    await this.logout(ctx)
  }

  /**
   * Get current authenticated user
   * GET /api/v1/auth/me
   */
  async me({ response, auth }: HttpContext): Promise<void> {
    response.ok({ data: await this.serializeCurrentUser(auth.user!) })
  }

  /**
   * Request password reset
   * POST /api/v1/auth/forgot-password
   */
  async forgotPassword(ctx: HttpContext): Promise<void> {
    const { request, response } = ctx
    const audit = new AuditContext(ctx)
    const startedAt = Date.now()
    const { email } = await request.validateUsing(forgotPasswordValidator)

    // Over the limit of the account, the request ends like one for an unknown email
    const isMailAllowed = await countPasswordResetMail(email)
    const user = isMailAllowed ? await this.authService.findByEmail(email) : null

    // Always return success to prevent email enumeration
    if (user) {
      const token = await this.authService.createPasswordResetToken(user)
      // Send password reset email (non-blocking)
      this.mailService
        .sendPasswordResetEmail(user.email, token, user.fullName ?? undefined)
        .catch((err) => logger.error({ err }, 'Failed to send password reset email'))

      // Emit audit event for password reset request
      audit.emitWithActor(
        AUDIT_EVENT_TYPES.AUTH_PASSWORD_RESET_REQUEST,
        audit.createUserActor(user.id),
        { type: 'user', id: user.id }
      )
    }

    await waitForUniformResponse(startedAt)
    response.ok({
      message: 'If an account exists with this email, you will receive a password reset link.',
    })
  }

  /**
   * Reset password using token
   * POST /api/v1/auth/reset-password
   */
  async resetPassword(ctx: HttpContext): Promise<void> {
    const { request, response } = ctx
    const audit = new AuditContext(ctx)
    const { token, password } = await request.validateUsing(resetPasswordValidator)

    const user = await this.authService.resetPassword(token, password)

    if (!user) {
      response.badRequest({
        error: 'InvalidToken',
        message: 'Invalid or expired password reset token',
      })
      return
    }

    // Emit audit event for password reset
    audit.emitWithActor(AUDIT_EVENT_TYPES.AUTH_PASSWORD_RESET, audit.createUserActor(user.id), {
      type: 'user',
      id: user.id,
    })
    void hookRegistry.doAction('auth:password_reset', { userId: user.id })

    response.ok({
      message: 'Password has been reset successfully',
    })
  }

  /**
   * Verify the email of the signed-in user, using the token sent to that address
   * GET /api/v1/auth/verify-email/:token
   */
  async verifyEmail(ctx: HttpContext): Promise<void> {
    const { params, response, auth } = ctx
    const audit = new AuditContext(ctx)
    const user = auth.user!

    if (!(await this.authService.verifyEmail(params.token, user))) {
      response.badRequest({
        error: 'InvalidToken',
        message: 'Invalid or expired verification token',
      })
      return
    }

    // Emit audit event for email verification
    audit.emitWithActor(AUDIT_EVENT_TYPES.AUTH_EMAIL_VERIFY, audit.createUserActor(user.id), {
      type: 'user',
      id: user.id,
    })

    response.ok({
      message: 'Email verified successfully',
    })
  }

  /**
   * Resend email verification
   * POST /api/v1/auth/resend-verification
   */
  async resendVerification(ctx: HttpContext): Promise<void> {
    const { response, auth } = ctx
    const user = auth.user!

    if (user.emailVerified) {
      response.badRequest({
        error: 'AlreadyVerified',
        message: 'Email is already verified',
      })
      return
    }

    if (isPlaceholderEmail(user.email)) {
      response.badRequest({
        error: 'NoEmailAddress',
        message: 'Your account has no email address to verify',
      })
      return
    }

    const token = await this.authService.createEmailVerificationToken(user)
    const { success } = await this.mailService.sendVerificationEmail(
      user.email,
      token,
      user.fullName ?? undefined
    )
    if (!success) {
      this.reportUnsentMail(ctx)
      return
    }

    response.ok({
      message: 'Verification email has been sent',
    })
  }

  /**
   * Update user profile
   * PUT /api/v1/auth/profile
   */
  async updateProfile({ request, response, auth }: HttpContext): Promise<void> {
    const data = await request.validateUsing(updateProfileValidator)
    const user = auth.user!

    if (data.fullName !== undefined) {
      user.fullName = data.fullName
    }
    if (data.avatarUrl !== undefined) {
      user.avatarUrl = data.avatarUrl
    }

    await user.save()

    response.ok({
      data: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        emailVerified: user.emailVerified,
        mfaEnabled: user.mfaEnabled,
        avatarUrl: user.avatarUrl,
      },
      message: 'Profile updated successfully',
    })
  }

  /**
   * Change password
   * PUT /api/v1/auth/password
   */
  async changePassword(ctx: HttpContext): Promise<void> {
    const { request, response, auth } = ctx
    const audit = new AuditContext(ctx)
    const { currentPassword, newPassword, mfaCode } =
      await request.validateUsing(changePasswordValidator)
    const user = auth.user!

    // A session alone does not prove who asks: the first password is set from a link sent by email
    if (!user.password && !isPlaceholderEmail(user.email)) {
      const token = await this.authService.createPasswordResetToken(user)
      const { success } = await this.mailService.sendPasswordResetEmail(
        user.email,
        token,
        user.fullName ?? undefined
      )
      audit.emit(AUDIT_EVENT_TYPES.AUTH_PASSWORD_RESET_REQUEST, { type: 'user', id: user.id })
      if (!success) {
        this.reportUnsentMail(ctx)
        return
      }
      response.conflict({
        error: 'PasswordNotSet',
        message: 'Your account has no password yet. We have emailed you a link to set one.',
      })
      return
    }

    if (!user.password) {
      if (!(await this.setFirstPassword(ctx, user, newPassword, mfaCode))) return
    } else if (!(await this.authService.changePassword(user, currentPassword, newPassword))) {
      response.badRequest({
        error: 'InvalidPassword',
        message: 'Current password is incorrect',
      })
      return
    }

    // The change revoked every session: open a new one for this browser
    await auth.use('web').login(user)

    // Emit audit event for password change
    audit.emit(AUDIT_EVENT_TYPES.AUTH_PASSWORD_CHANGE, { type: 'user', id: user.id })

    response.ok({
      message: 'Password changed successfully',
    })
  }

  /**
   * Tell a signed-in user that the link they asked for was not sent. Never use it for a request
   * without a session: the answer would tell whether the address has an account.
   *
   * The request is rolled back: creating the new token deleted the one of the link sent before,
   * which must keep working.
   */
  private reportUnsentMail(ctx: HttpContext): void {
    ctx.requestFailed = true
    ctx.response.serviceUnavailable({
      error: 'MailNotSent',
      message: 'We could not send you the email. Please try again later.',
    })
  }

  /**
   * Set the first password of an account that no email can reach. The proof is the second
   * factor when one is enabled, and a recent sign-in otherwise.
   *
   * @returns false when the proof is missing or wrong, after sending the refusal
   */
  private async setFirstPassword(
    ctx: HttpContext,
    user: User,
    newPassword: string,
    mfaCode: string | undefined
  ): Promise<boolean> {
    const { response } = ctx
    if (!user.mfaEnabled && !hasRecentSignIn(ctx)) {
      response.forbidden({
        error: 'RecentSignInRequired',
        message: 'Sign out, then sign in again to set a password',
      })
      return false
    }
    if (user.mfaEnabled && !(mfaCode && (await this.mfaService.verifyUserMfa(user, mfaCode)))) {
      response.badRequest({
        error: 'InvalidCode',
        message: mfaCode
          ? 'Invalid verification code'
          : 'Enter an authenticator or backup code to set a password',
      })
      return false
    }

    user.password = newPassword
    await user.save()
    return true
  }

  /**
   * Get login history
   * GET /api/v1/auth/login-history
   *
   * Uses ctx.authDb to query with RLS context (app.user_id is set).
   * The RLS policy allows users to see their own login history across all tenants.
   */
  async loginHistory({ response, auth, authDb }: HttpContext): Promise<void> {
    const user = auth.user!

    // Use authDb for RLS-aware query (user_id = app_current_user_id())
    // If authDb is not available (shouldn't happen with authContext middleware), fall back to service
    const history = authDb
      ? await this.authService.getLoginHistoryWithClient(user.id, authDb)
      : await this.authService.getLoginHistory(user.id)

    response.ok({
      data: history.map((entry) => ({
        id: entry.id,
        loginMethod: entry.loginMethod,
        success: entry.success,
        ipAddress: entry.ipAddress,
        userAgent: entry.userAgent,
        failureReason: entry.failureReason,
        createdAt: entry.createdAt,
      })),
    })
  }
}
