import type { HttpContext } from '@adonisjs/core/http'
import { verifyMfaValidator, enableMfaValidator } from '#validators/auth'
import MfaService from '#services/mfa_service'
import { hasRecentSignIn } from '#services/session_user_provider'
import { AuditContext } from '#services/audit_context'
import { AUDIT_EVENT_TYPES } from '#constants/audit_events'

const MFA_SETUP_KEY = 'mfa_setup'
const MFA_SETUP_LIFETIME_MS = 10 * 60 * 1000

/**
 * Setup waiting for its first code. Kept in the encrypted session, so that the
 * client can neither choose the secret nor the backup codes.
 */
interface PendingMfaSetup {
  userId: number
  secret: string
  backupCodeHashes: string[]
  expiresAt: number
}

export default class MfaController {
  private mfaService = new MfaService()

  /**
   * Get MFA setup data (secret, QR code, backup codes)
   * POST /api/v1/auth/mfa/setup
   */
  async setup(ctx: HttpContext): Promise<void> {
    const { response, auth, session } = ctx
    const user = auth.user!

    if (user.mfaEnabled) {
      response.badRequest({
        error: 'MfaAlreadyEnabled',
        message: 'MFA is already enabled for this account',
      })
      return
    }

    // enable() asks for the password. Without one, the sign-in itself is the proof
    if (!user.password && !hasRecentSignIn(ctx)) {
      response.forbidden({
        error: 'RecentSignInRequired',
        message: 'Sign out, then sign in again to set up two-factor authentication',
      })
      return
    }

    const setupData = await this.mfaService.generateSetup(user)
    session.put(MFA_SETUP_KEY, {
      userId: user.id,
      secret: setupData.secret,
      backupCodeHashes: this.mfaService.hashBackupCodes(setupData.backupCodes),
      expiresAt: Date.now() + MFA_SETUP_LIFETIME_MS,
    } satisfies PendingMfaSetup)

    response.ok({
      data: {
        secret: setupData.secret,
        qrCode: setupData.qrCodeDataUrl,
        backupCodes: setupData.backupCodes,
      },
      message: 'Scan the QR code with your authenticator app',
    })
  }

  /**
   * Enable MFA after verifying the code
   * POST /api/v1/auth/mfa/enable
   */
  async enable(ctx: HttpContext): Promise<void> {
    const { request, response, auth, session } = ctx
    const audit = new AuditContext(ctx)
    const user = auth.user!
    const { code, currentPassword } = await request.validateUsing(enableMfaValidator)

    if (user.mfaEnabled) {
      response.badRequest({
        error: 'MfaAlreadyEnabled',
        message: 'MFA is already enabled for this account',
      })
      return
    }

    const setup = session.get(MFA_SETUP_KEY) as PendingMfaSetup | undefined
    if (!setup || setup.userId !== user.id || setup.expiresAt <= Date.now()) {
      response.badRequest({
        error: 'MfaSetupExpired',
        message: 'MFA setup has expired. Please start again.',
      })
      return
    }

    // A stolen session alone must not be able to lock the owner out with a second factor.
    // For an account without a password, setup() required a recent sign-in
    if (user.password && !(currentPassword && (await user.verifyPassword(currentPassword)))) {
      response.badRequest({
        error: 'InvalidPassword',
        message: currentPassword
          ? 'Current password is incorrect'
          : 'Enter your current password to enable MFA',
      })
      return
    }

    const success = await this.mfaService.enable(user, setup.secret, code, setup.backupCodeHashes)

    if (!success) {
      response.badRequest({
        error: 'InvalidCode',
        message: 'Invalid verification code',
      })
      return
    }

    // Enabling MFA revoked every session: open a new one for this browser
    session.forget(MFA_SETUP_KEY)
    await auth.use('web').login(user)

    // Emit audit event for MFA enable
    audit.emit(AUDIT_EVENT_TYPES.AUTH_MFA_ENABLE, { type: 'user', id: user.id })

    response.ok({
      data: { mfaEnabled: true },
      message: 'MFA has been enabled successfully',
    })
  }

  /**
   * Disable MFA
   * POST /api/v1/auth/mfa/disable
   */
  async disable(ctx: HttpContext): Promise<void> {
    const { request, response, auth } = ctx
    const audit = new AuditContext(ctx)
    const user = auth.user!
    const { code } = await request.validateUsing(verifyMfaValidator)

    if (!user.mfaEnabled) {
      response.badRequest({
        error: 'MfaNotEnabled',
        message: 'MFA is not enabled for this account',
      })
      return
    }

    // Verify MFA code before disabling
    const isValid = await this.mfaService.verifyUserMfa(user, code)

    if (!isValid) {
      response.badRequest({
        error: 'InvalidCode',
        message: 'Invalid verification code',
      })
      return
    }

    await this.mfaService.disable(user)

    // Disabling MFA revoked every session: open a new one for this browser
    await auth.use('web').login(user)

    // Emit audit event for MFA disable
    audit.emit(AUDIT_EVENT_TYPES.AUTH_MFA_DISABLE, { type: 'user', id: user.id })

    response.ok({
      data: { mfaEnabled: false },
      message: 'MFA has been disabled successfully',
    })
  }

  /**
   * Get MFA status
   * GET /api/v1/auth/mfa/status
   */
  async status({ response, auth }: HttpContext): Promise<void> {
    const user = auth.user!

    response.ok({
      data: {
        mfaEnabled: user.mfaEnabled,
        backupCodesRemaining: user.getMfaBackupCodes().length,
      },
    })
  }

  /**
   * Regenerate backup codes
   * POST /api/v1/auth/mfa/regenerate-backup-codes
   */
  async regenerateBackupCodes({ request, response, auth }: HttpContext): Promise<void> {
    const user = auth.user!
    const { code } = await request.validateUsing(verifyMfaValidator)

    if (!user.mfaEnabled) {
      response.badRequest({
        error: 'MfaNotEnabled',
        message: 'MFA is not enabled for this account',
      })
      return
    }

    // Verify MFA code before regenerating
    const isValid = await this.mfaService.verifyUserMfa(user, code)

    if (!isValid) {
      response.badRequest({
        error: 'InvalidCode',
        message: 'Invalid verification code',
      })
      return
    }

    const backupCodes = await this.mfaService.regenerateBackupCodes(user)

    response.ok({
      data: { backupCodes },
      message: 'Backup codes have been regenerated',
    })
  }
}
