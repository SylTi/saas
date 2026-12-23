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
import SignInService from '#services/sign_in_service'
import { signInPolicy } from '#services/sign_in_policy'
import { clearUserInfoCookie } from '#services/cookie_signing_service'
import TenantInvitation from '#models/tenant_invitation'
import TenantMembership from '#models/tenant_membership'
import Tenant from '#models/tenant'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import User from '#models/user'
import type { LoginMethod } from '#models/login_history'
import { TENANT_ROLES, type TenantRole } from '#constants/roles'
import { AuditContext } from '#services/audit_context'
import { AUDIT_EVENT_TYPES } from '#constants/audit_events'
import { systemOps } from '#services/system_operation_service'
import { hookRegistry } from '@saas/plugins-core'
import type { RegisterResponseDTO } from '@saas/shared'
import { tenantQuotaService } from '#services/tenant_quota_service'
import { isSameEmail } from '#utils/email'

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

export default class AuthController {
  private authService = new AuthService()
  private mailService = new MailService()
  private mfaService = new MfaService()
  private signIn = new SignInService()

  private serializeTier(tier: SubscriptionTier) {
    return {
      id: tier.id,
      slug: tier.slug,
      name: tier.name,
      description: null,
      level: tier.level,
      maxTeamMembers: tier.maxTeamMembers,
      priceMonthly: tier.priceMonthly,
      yearlyDiscountPercent: tier.yearlyDiscountPercent,
      features: tier.features,
      isActive: tier.isActive,
    }
  }

  /**
   * Get effective tier for a tenant (tenant is the billing unit)
   *
   * Uses system RLS context because:
   * - This is called during login/me where no tenant context is set
   * - Tier data is not security-sensitive (just determines features)
   * - The subscription policy requires either system bypass or tenant_id match
   */
  private async getEffectiveTier(tenantId: number | null) {
    if (tenantId) {
      // Use system context to bypass RLS for subscription lookup
      const tenantSubscription = await systemOps.withSystemContext(async (trx) => {
        return Subscription.getActiveForTenant(tenantId, trx)
      })
      if (tenantSubscription?.tier) {
        return tenantSubscription.tier
      }
    }

    // Free tier lookup also needs system context for consistency
    return systemOps.withSystemContext(async (trx) => {
      return SubscriptionTier.getFreeTier(trx)
    })
  }

  /**
   * Register a new user
   * POST /api/v1/auth/register
   *
   * Creates a personal tenant for every new user.
   * Security: Returns generic response to prevent user enumeration.
   * Generic responses take a uniform time to prevent timing-based attacks.
   *
   * Uses system RLS context for invitation lookup and tenant/membership creation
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

    // Check for valid invitation if token is provided
    // Uses system context because tenant_invitations has RLS
    let invitationData: {
      id: number
      tenantId: number
      email: string
      role: TenantRole
      status: string
      expiresAt: Date | null
      tenantName: string
      tenantSlug: string
      memberCount: number
    } | null = null

    if (data.invitationToken) {
      invitationData = await systemOps.withSystemContext(async (trx) => {
        const invitation = await TenantInvitation.query({ client: trx })
          .where('token', data.invitationToken!)
          .preload('tenant', (query) => {
            query.preload('memberships')
          })
          .first()

        if (!invitation) {
          return null
        }

        return {
          id: invitation.id,
          tenantId: invitation.tenantId,
          email: invitation.email,
          role: invitation.role as TenantRole,
          status: invitation.status,
          expiresAt: invitation.expiresAt?.toJSDate() ?? null,
          tenantName: invitation.tenant.name,
          tenantSlug: invitation.tenant.slug,
          memberCount: invitation.tenant.memberships.length,
        }
      })

      if (!invitationData) {
        response.badRequest({
          error: 'InvalidInvitation',
          message: 'Invalid invitation token',
        })
        return
      }

      // Check if invitation is valid
      const isExpired = invitationData.expiresAt && new Date() > invitationData.expiresAt
      if (invitationData.status !== 'pending') {
        response.badRequest({
          error: 'InvalidInvitation',
          message: `This invitation has been ${invitationData.status}`,
        })
        return
      }
      if (isExpired) {
        response.badRequest({
          error: 'InvalidInvitation',
          message: 'This invitation has expired',
        })
        return
      }

      // Verify email matches invitation
      if (!(await isSameEmail(invitationData.email, data.email))) {
        response.badRequest({
          error: 'EmailMismatch',
          message: 'Your email does not match the invitation email',
        })
        return
      }

      // Check tenant member limit (need to load tier to check)
      const canAddMember = await systemOps.withSystemContext(async (trx) => {
        const tenant = await Tenant.query({ client: trx })
          .where('id', invitationData!.tenantId)
          .first()
        if (!tenant) return false
        const limits = await tenantQuotaService.getEffectiveLimits(tenant, trx)
        return !tenantQuotaService.willExceed(limits.members, invitationData!.memberCount, 1)
      })

      if (!canAddMember) {
        response.badRequest({
          error: 'LimitReached',
          message: 'This tenant has reached its member limit',
        })
        return
      }
    }

    // Create the user, personal tenant and memberships in one transaction: an account
    // without a tenant is unusable and could not be registered again.
    // Uses system context because tenants and tenant_memberships have RLS
    const createAccount = systemOps.withSystemContext(async (trx) => {
      const { user, verificationToken } = await this.authService.register(data, trx)

      // Create personal tenant for every user (tenant is the billing unit)
      const newPersonalTenant = await Tenant.createWithMainApp(
        {
          name: user.fullName || user.email.split('@')[0],
          slug: `personal-${user.id}-${Date.now()}`,
          type: 'personal',
          ownerId: user.id,
          balance: 0,
          balanceCurrency: 'usd',
        },
        trx
      )

      // Add user as owner of their personal tenant
      await TenantMembership.create(
        {
          userId: user.id,
          tenantId: newPersonalTenant.id,
          role: TENANT_ROLES.OWNER,
        },
        { client: trx }
      )

      // Set personal tenant as current tenant
      let currentTenantId = newPersonalTenant.id
      let joined: { id: number; name: string; slug: string; role: string } | null = null

      // Auto-join tenant if there's a valid invitation
      if (invitationData) {
        // Add user to invited tenant
        await TenantMembership.create(
          {
            userId: user.id,
            tenantId: invitationData.tenantId,
            role: invitationData.role,
          },
          { client: trx }
        )

        // Update user's current tenant to the invited one
        currentTenantId = invitationData.tenantId

        // Mark invitation as accepted
        await TenantInvitation.query({ client: trx })
          .where('id', invitationData.id)
          .update({ status: 'accepted' })

        joined = {
          id: invitationData.tenantId,
          name: invitationData.tenantName,
          slug: invitationData.tenantSlug,
          role: invitationData.role,
        }
      }

      // Update user's current tenant (User table doesn't have RLS but we're in transaction)
      await User.query({ client: trx }).where('id', user.id).update({
        current_tenant_id: currentTenantId,
      })
      user.currentTenantId = currentTenantId

      return { user, verificationToken, personalTenant: newPersonalTenant, joinedTenant: joined }
    })

    const account = await createAccount.catch((error: unknown) => {
      if (isDuplicateEmailError(error)) return null
      throw error
    })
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
    hookRegistry
      .doAction('team:created', { tenantId: personalTenant.id, ownerId: user.id, type: 'personal' })
      .catch(() => {})
    hookRegistry
      .doAction('auth:registered', {
        userId: user.id,
        email: user.email,
        tenantId: personalTenant.id,
      })
      .catch(() => {})

    // For new registrations with invitation, we can be more specific
    // since the invitation token already proves the user was invited
    if (joinedTenant) {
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
      hookRegistry.doAction('auth:mfa_verified', { userId: user.id }).catch(() => {})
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
  private async serializeCurrentUser(user: User) {
    // Load current tenant if exists
    if (user.currentTenantId) {
      await user.load('currentTenant')
    }

    const effectiveTier = await this.getEffectiveTier(user.currentTenantId)

    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      currentTenantId: user.currentTenantId,
      currentTenant: user.currentTenant
        ? {
            id: user.currentTenant.id,
            name: user.currentTenant.name,
            slug: user.currentTenant.slug,
            type: user.currentTenant.type,
            balance: user.currentTenant.balance,
            balanceCurrency: user.currentTenant.balanceCurrency,
          }
        : null,
      effectiveSubscriptionTier: this.serializeTier(effectiveTier),
      emailVerified: user.emailVerified,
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
      hookRegistry.doAction('auth:logged_out', { userId }).catch(() => {})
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

    const user = await this.authService.findByEmail(email)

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
    hookRegistry.doAction('auth:password_reset', { userId: user.id }).catch(() => {})

    response.ok({
      message: 'Password has been reset successfully',
    })
  }

  /**
   * Verify email using token
   * GET /api/v1/auth/verify-email/:token
   */
  async verifyEmail(ctx: HttpContext): Promise<void> {
    const { params, response } = ctx
    const audit = new AuditContext(ctx)
    const { token } = params

    const user = await this.authService.verifyEmail(token)

    if (!user) {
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
  async resendVerification({ response, auth }: HttpContext): Promise<void> {
    const user = auth.user!

    if (user.emailVerified) {
      response.badRequest({
        error: 'AlreadyVerified',
        message: 'Email is already verified',
      })
      return
    }

    const token = await this.authService.createEmailVerificationToken(user)
    // Send verification email (non-blocking)
    this.mailService
      .sendVerificationEmail(user.email, token, user.fullName ?? undefined)
      .catch((err) => logger.error({ err }, 'Failed to send verification email'))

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
    const { currentPassword, newPassword } = await request.validateUsing(changePasswordValidator)
    const user = auth.user!

    const success = await this.authService.changePassword(user, currentPassword, newPassword)

    if (!success) {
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
