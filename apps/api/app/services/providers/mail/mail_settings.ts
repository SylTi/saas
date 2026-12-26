/**
 * Mail provider names and the settings each one needs.
 *
 * Imported by start/env.ts, so this module must not import the env service.
 */

export const MAIL_PROVIDERS = [
  'resend',
  'brevo',
  'mailgun',
  'postmark',
  'sendgrid',
  'ses',
  'smtp',
] as const

export type MailProviderName = (typeof MAIL_PROVIDERS)[number]

export const DEFAULT_MAIL_PROVIDER: MailProviderName = 'resend'

/** Variables a provider cannot send without */
const REQUIRED_SETTINGS: Record<MailProviderName, string[]> = {
  resend: ['RESEND_API_KEY'],
  brevo: ['BREVO_API_KEY'],
  mailgun: ['MAILGUN_API_KEY', 'MAILGUN_DOMAIN'],
  postmark: ['POSTMARK_SERVER_TOKEN'],
  sendgrid: ['SENDGRID_API_KEY'],
  ses: ['SES_REGION', 'SES_ACCESS_KEY_ID', 'SES_SECRET_ACCESS_KEY'],
  smtp: ['SMTP_HOST'],
}

/**
 * @returns The required variables of the provider that are not set
 */
export function missingMailSettings(
  provider: MailProviderName,
  read: (key: string) => unknown
): string[] {
  return REQUIRED_SETTINGS[provider].filter((key) => {
    const value = read(key)
    return value === undefined || value === ''
  })
}

/**
 * Refuses to start a production server whose mail provider has no credentials: the console
 * fallback would drop every mail, sign-up verifications and password resets included.
 * Development and test keep the fallback.
 *
 * @throws {Error} In production, naming the missing variables (never their values)
 */
export function assertMailSettings(
  nodeEnv: string,
  provider: MailProviderName,
  read: (key: string) => unknown
): void {
  if (nodeEnv !== 'production') {
    return
  }
  const missing = missingMailSettings(provider, read)
  if (missing.length > 0) {
    throw new Error(
      `MAIL_PROVIDER is "${provider}" but ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} ` +
        'not set. Set the missing variables, or choose another MAIL_PROVIDER.'
    )
  }
}
