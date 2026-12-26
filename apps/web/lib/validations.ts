import { z } from 'zod'

/**
 * Validation schemas matching backend validators (apps/api/app/validators/auth.ts)
 * These must stay in sync with backend validation rules.
 * Messages are keys of the skeleton translation catalog: render them with t().
 */

/**
 * Register form validation
 * Backend: email (required, email), password (8-128), fullName (optional, 2-255)
 */
export const registerSchema = z.object({
  fullName: z
    .string()
    .min(2, 'validation.nameMin')
    .max(255, 'validation.nameMax')
    .optional()
    .or(z.literal('')),
  email: z.string().email('validation.invalidEmail'),
  password: z
    .string()
    .min(8, 'validation.passwordMin')
    .max(128, 'validation.passwordMax'),
  passwordConfirmation: z.string(),
}).refine((data) => data.password === data.passwordConfirmation, {
  message: 'validation.passwordsDontMatch',
  path: ['passwordConfirmation'],
})

export type RegisterFormData = z.infer<typeof registerSchema>

/**
 * TOTP code (6 digits) or backup code (XXXXX-XXXXX)
 * Backend ignores case and hyphens in backup codes
 */
const mfaOrBackupCode = z
  .string()
  .trim()
  .regex(/^(\d{6}|[A-Za-z0-9]{5}-?[A-Za-z0-9]{5})$/, 'validation.mfaOrBackupCode')

/**
 * Login form validation
 * Backend: email (required, email), password (required), mfaCode (optional, TOTP or backup code)
 */
export const loginSchema = z.object({
  email: z.string().email('validation.invalidEmail'),
  password: z.string().min(1, 'validation.passwordRequired'),
  mfaCode: mfaOrBackupCode.optional().or(z.literal('')),
})

export type LoginFormData = z.infer<typeof loginSchema>

/**
 * Forgot password form validation
 * Backend: email (required, email)
 */
export const forgotPasswordSchema = z.object({
  email: z.string().email('validation.invalidEmail'),
})

export type ForgotPasswordFormData = z.infer<typeof forgotPasswordSchema>

/**
 * Reset password form validation
 * Backend: password (8-128), passwordConfirmation (same as password)
 */
export const resetPasswordSchema = z.object({
  password: z
    .string()
    .min(8, 'validation.passwordMin')
    .max(128, 'validation.passwordMax'),
  passwordConfirmation: z.string(),
}).refine((data) => data.password === data.passwordConfirmation, {
  message: 'validation.passwordsDontMatch',
  path: ['passwordConfirmation'],
})

export type ResetPasswordFormData = z.infer<typeof resetPasswordSchema>

/**
 * MFA code validation when enabling MFA
 * Backend: code (exactly 6 digits)
 */
export const mfaCodeSchema = z.object({
  code: z
    .string()
    .length(6, 'validation.codeLength')
    .regex(/^\d+$/, 'validation.codeDigits'),
})

/**
 * MFA code validation when disabling MFA
 * Backend: code (TOTP or backup code)
 */
export const disableMfaSchema = z.object({
  code: mfaOrBackupCode,
})

export type DisableMfaFormData = z.infer<typeof disableMfaSchema>

/**
 * Profile update form validation
 * Backend: fullName (optional, 2-255), avatarUrl (optional, valid URL or null)
 */
export const profileSchema = z.object({
  fullName: z
    .string()
    .min(2, 'validation.nameMin')
    .max(255, 'validation.nameMax')
    .optional()
    .or(z.literal('')),
  avatarUrl: z.string().url('validation.invalidUrl').optional().or(z.literal('')),
})

export type ProfileFormData = z.infer<typeof profileSchema>

/**
 * Change password form validation
 * Backend: currentPassword (required), newPassword (8-128), newPasswordConfirmation (same as newPassword),
 * mfaCode (optional, TOTP or backup code)
 */
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'validation.currentPasswordRequired'),
  newPassword: z
    .string()
    .min(8, 'validation.passwordMin')
    .max(128, 'validation.passwordMax'),
  newPasswordConfirmation: z.string(),
  mfaCode: mfaOrBackupCode.optional().or(z.literal('')),
}).refine((data) => data.newPassword === data.newPasswordConfirmation, {
  message: 'validation.passwordsDontMatch',
  path: ['newPasswordConfirmation'],
})

export type ChangePasswordFormData = z.infer<typeof changePasswordSchema>
