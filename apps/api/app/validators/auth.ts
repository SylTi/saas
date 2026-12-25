import vine from '@vinejs/vine'

/**
 * Validator for user registration
 * Emails are canonicalized by AuthService, for every sign-in method alike
 */
export const registerValidator = vine.compile(
  vine.object({
    email: vine.string().trim().email(),
    password: vine.string().minLength(8).maxLength(128),
    fullName: vine.string().minLength(2).maxLength(255).optional(),
    invitationToken: vine.string().optional(),
  })
)

/**
 * Validator for user login
 * mfaCode accepts both:
 * - 6-digit TOTP codes
 * - 10-character backup codes (alphanumeric, format: XXXXX-XXXXX)
 */
export const loginValidator = vine.compile(
  vine.object({
    email: vine.string().trim().email(),
    password: vine.string(),
    mfaCode: vine
      .string()
      .minLength(6)
      .maxLength(11) // 10 chars + 1 hyphen for backup codes
      .optional(),
  })
)

/**
 * Validator for forgot password request
 */
export const forgotPasswordValidator = vine.compile(
  vine.object({
    email: vine.string().trim().email(),
  })
)

/**
 * Validator for password reset
 */
export const resetPasswordValidator = vine.compile(
  vine.object({
    token: vine.string(),
    password: vine.string().minLength(8).maxLength(128),
    passwordConfirmation: vine.string().sameAs('password'),
  })
)

/**
 * Validator for MFA verification
 * Accepts both:
 * - 6-digit TOTP codes
 * - 10-character backup codes (alphanumeric, format: XXXXX-XXXXX)
 */
export const verifyMfaValidator = vine.compile(
  vine.object({
    code: vine.string().minLength(6).maxLength(11),
  })
)

/**
 * Validator for enabling MFA
 * The secret and backup codes are the ones the server issued at setup
 */
export const enableMfaValidator = vine.compile(
  vine.object({
    code: vine.string().fixedLength(6),
    // Accounts created through OAuth have none; the controller requires it from the others
    currentPassword: vine.string().optional(),
  })
)

/**
 * Custom rule to validate URL protocol (prevent javascript: XSS)
 */
const safeUrlProtocol = vine.createRule((value, _, field) => {
  if (typeof value !== 'string') return
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol)) {
      field.report('Only http and https URLs are allowed', 'safeUrlProtocol', field)
    }
  } catch {
    field.report('Invalid URL format', 'safeUrlProtocol', field)
  }
})

/**
 * Validator for profile update
 */
export const updateProfileValidator = vine.compile(
  vine.object({
    // null removes the name; the body parser turns an empty string into null
    fullName: vine.string().minLength(2).maxLength(255).nullable().optional(),
    avatarUrl: vine.string().url().use(safeUrlProtocol()).optional().nullable(),
  })
)

/**
 * Validator for password change
 */
export const changePasswordValidator = vine.compile(
  vine.object({
    currentPassword: vine.string(),
    newPassword: vine.string().minLength(8).maxLength(128),
    newPasswordConfirmation: vine.string().sameAs('newPassword'),
    // TOTP or backup code, only read for a first password set from the session
    mfaCode: vine.string().minLength(6).maxLength(11).optional(),
  })
)
