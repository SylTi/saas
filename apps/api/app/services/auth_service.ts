import { DateTime } from 'luxon'
import { errors } from '@adonisjs/auth'
import hash from '@adonisjs/core/services/hash'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import User from '#models/user'
import PasswordResetToken from '#models/password_reset_token'
import EmailVerificationToken from '#models/email_verification_token'
import LoginHistory from '#models/login_history'
import type { LoginMethod } from '#models/login_history'
import AuthToken from '#models/auth_token'
import OAuthAccount from '#models/oauth_account'
import TenantMembership from '#models/tenant_membership'
import { systemOps } from '#services/system_operation_service'
import { canonicalizeEmail, getEmailLookupCandidates } from '#utils/email'
import { setRlsContext, setSystemRlsContext } from '#utils/rls_context'

interface RegisterData {
  email: string
  password: string
  fullName?: string
}

interface LoginResult {
  user: User
  requiresMfa: boolean
}

interface RegisterResult {
  user: User
  verificationToken: string
}

export default class AuthService {
  /**
   * Register a new user
   *
   * Runs in the caller's transaction so that a failure in the rest of the sign-up
   * does not leave an account without a workspace.
   */
  async register(data: RegisterData, trx: TransactionClientContract): Promise<RegisterResult> {
    const user = await User.create(
      {
        email: await canonicalizeEmail(data.email),
        password: data.password,
        fullName: data.fullName || null,
        role: 'user',
        emailVerified: false,
        mfaEnabled: false,
      },
      { client: trx }
    )

    // Create email verification token
    const verificationToken = await this.createEmailVerificationToken(user, trx)

    return { user, verificationToken }
  }

  /**
   * Attempt to login a user with email and password
   *
   * An unknown email and an account without a password both cost one hash, like a
   * wrong password, so the response time does not reveal which one it was.
   */
  async login(email: string, password: string): Promise<LoginResult> {
    const user = await this.findByEmail(email)

    if (!user?.password) {
      await this.hashDecoyPassword(password)
      throw new errors.E_INVALID_CREDENTIALS('Invalid user credentials')
    }
    if (!(await user.verifyPassword(password))) {
      throw new errors.E_INVALID_CREDENTIALS('Invalid user credentials')
    }

    return {
      user,
      requiresMfa: user.mfaEnabled,
    }
  }

  /**
   * Spend the time of a password hash without using the result
   */
  async hashDecoyPassword(password: string): Promise<void> {
    await hash.use('scrypt').make(password)
  }

  /**
   * Hand an account whose email was never verified over to the person who just
   * proved to own that email.
   *
   * Anyone could have created the account, so nothing its creator set up may keep
   * working: password, second factor, sessions, linked providers and tokens.
   *
   * @param trx - Transaction with system RLS context
   */
  async claimUnverifiedAccount(user: User, trx: TransactionClientContract): Promise<void> {
    user.password = null
    user.clearMfa()
    user.emailVerified = true
    user.emailVerifiedAt = DateTime.now()
    user.revokeSessions()
    await user.useTransaction(trx).save()

    await OAuthAccount.query({ client: trx }).where('user_id', user.id).delete()
    await PasswordResetToken.query({ client: trx }).where('user_id', user.id).delete()
    await EmailVerificationToken.query({ client: trx }).where('user_id', user.id).delete()

    // auth_tokens rows are only visible within their own tenant
    const memberships = await TenantMembership.query({ client: trx }).where('user_id', user.id)
    for (const { tenantId } of memberships) {
      await setRlsContext(trx, tenantId, user.id)
      await AuthToken.query({ client: trx })
        .where('tenant_id', tenantId)
        .where('user_id', user.id)
        .delete()
    }
    await setSystemRlsContext(trx)
  }

  /**
   * Record a login attempt in history
   *
   * Uses system RLS context because login history is recorded during
   * public authentication flows before user context is established.
   */
  async recordLoginAttempt(
    userId: number,
    method: LoginMethod,
    success: boolean,
    ipAddress?: string,
    userAgent?: string,
    failureReason?: string,
    tenantId?: number | null
  ): Promise<void> {
    await systemOps.withSystemContext(async (trx) => {
      await LoginHistory.create(
        {
          userId,
          tenantId: tenantId ?? null,
          loginMethod: method,
          success,
          ipAddress: ipAddress || null,
          userAgent: userAgent || null,
          failureReason: failureReason || null,
        },
        { client: trx }
      )
    })
  }

  /**
   * Create a password reset token
   * Returns the plaintext token to send via email (hash is stored in DB)
   */
  async createPasswordResetToken(user: User): Promise<string> {
    // Delete any existing tokens for this user
    await PasswordResetToken.query().where('user_id', user.id).delete()

    const { plainToken, hashedToken } = PasswordResetToken.generateToken()
    const expiresAt = DateTime.now().plus({ hours: 1 })

    await PasswordResetToken.create({
      userId: user.id,
      token: hashedToken,
      expiresAt,
    })

    return plainToken
  }

  /**
   * Verify and use a password reset token
   * Accepts the plaintext token, hashes it internally for lookup
   */
  async verifyPasswordResetToken(token: string): Promise<User | null> {
    const resetToken = await PasswordResetToken.findByPlainToken(token)

    if (!resetToken || resetToken.isExpired()) {
      return null
    }

    return resetToken.user
  }

  /**
   * Reset user password using token
   * Returns the user, or null when the token is invalid
   *
   * The token was sent to the address of the account, so using it also proves to own
   * that address: an account that was never verified is handed over first.
   */
  async resetPassword(token: string, newPassword: string): Promise<User | null> {
    const tokenOwner = await this.verifyPasswordResetToken(token)

    if (!tokenOwner) {
      return null
    }

    return systemOps.withSystemContext(async (trx) => {
      const user = await User.query({ client: trx })
        .where('id', tokenOwner.id)
        .forUpdate()
        .firstOrFail()

      if (!user.emailVerified) {
        await this.claimUnverifiedAccount(user, trx)
      }

      user.password = newPassword
      await user.useTransaction(trx).save()

      // Delete the used token (hash it for lookup)
      await PasswordResetToken.deleteByPlainToken(token)

      return user
    })
  }

  /**
   * Create an email verification token
   * Returns the plaintext token to send via email (hash is stored in DB)
   */
  async createEmailVerificationToken(user: User, trx?: TransactionClientContract): Promise<string> {
    // Delete any existing tokens for this user
    await EmailVerificationToken.query({ client: trx }).where('user_id', user.id).delete()

    const { plainToken, hashedToken } = EmailVerificationToken.generateToken()
    const expiresAt = DateTime.now().plus({ hours: 24 })

    await EmailVerificationToken.create(
      {
        userId: user.id,
        token: hashedToken,
        expiresAt,
      },
      { client: trx }
    )

    return plainToken
  }

  /**
   * Verify the email of the signed-in user
   * Accepts the plaintext token, hashes it internally for lookup
   *
   * The token only proves control of the mailbox. Anyone can register an address they do
   * not own, so the person must also hold the credentials of the account: a token of
   * another account is refused like an invalid one, and stays usable.
   *
   * @param user - Owner of the authenticated session
   * @returns false when the token is invalid for this user
   */
  async verifyEmail(token: string, user: User): Promise<boolean> {
    const verificationToken = await EmailVerificationToken.findByPlainToken(token)

    if (
      !verificationToken ||
      verificationToken.userId !== user.id ||
      verificationToken.isExpired()
    ) {
      return false
    }

    user.emailVerified = true
    user.emailVerifiedAt = DateTime.now()
    await user.save()

    // Delete the used token (hash it for lookup)
    await EmailVerificationToken.deleteByPlainToken(token)

    return true
  }

  /**
   * Change user password
   *
   * The current password proves that the owner of the account asks for it. An account without a
   * password (created through a provider) has no such proof, and a stolen session must not become
   * a permanent credential: its first password is set with resetPassword(), from a link sent to
   * the address of the account. The controller handles accounts that no email can reach.
   *
   * @returns false when the current password is wrong or the account has none
   */
  async changePassword(user: User, currentPassword: string, newPassword: string): Promise<boolean> {
    if (!user.password || !(await user.verifyPassword(currentPassword))) {
      return false
    }

    user.password = newPassword
    await user.save()

    return true
  }

  /**
   * Find user by email, whatever form the address was stored in
   */
  async findByEmail(email: string): Promise<User | null> {
    const candidates = await getEmailLookupCandidates(email)
    const users = await User.query().whereIn('email', candidates)
    const [bestMatch] = users.sort(
      (a, b) => candidates.indexOf(a.email) - candidates.indexOf(b.email)
    )
    return bestMatch ?? null
  }

  /**
   * Get user login history (uses default connection, no RLS)
   */
  async getLoginHistory(userId: number, limit: number = 10): Promise<LoginHistory[]> {
    return LoginHistory.query().where('user_id', userId).orderBy('created_at', 'desc').limit(limit)
  }

  /**
   * Get user login history with RLS context
   *
   * Uses the provided transaction client which has app.user_id set.
   * The RLS policy allows users to see their own login history (user_id = app_current_user_id()).
   */
  async getLoginHistoryWithClient(
    userId: number,
    client: Awaited<ReturnType<typeof import('@adonisjs/lucid/services/db').default.transaction>>,
    limit: number = 10
  ): Promise<LoginHistory[]> {
    return LoginHistory.query({ client })
      .where('user_id', userId)
      .orderBy('created_at', 'desc')
      .limit(limit)
  }
}
