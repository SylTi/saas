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
  'log',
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
  log: [],
}

function isUnset(value: unknown): boolean {
  return value === undefined || value === ''
}

/**
 * The variables naming the contact list of each provider (and SendGrid's unsubscribe group), null
 * for those without a list API. The log provider writes the calls to the server log, so it needs none.
 */
const CONTACT_SETTINGS: Record<MailProviderName, string[] | null> = {
  resend: ['RESEND_SEGMENT_ID'],
  brevo: ['BREVO_LIST_ID'],
  mailgun: ['MAILGUN_LIST_ADDRESS'],
  postmark: null,
  sendgrid: ['SENDGRID_LIST_ID', 'SENDGRID_UNSUBSCRIBE_GROUP_ID'],
  ses: ['SES_CONTACT_LIST_NAME'],
  smtp: null,
  log: null,
}

/**
 * Why the provider cannot manage contacts. Never blocks the boot: the plugins asking for contacts
 * see them unavailable.
 *
 * @returns null when the provider can manage contacts
 */
export function contactsUnavailableReason(
  provider: MailProviderName,
  read: (key: string) => unknown
): string | null {
  if (provider === 'log') {
    return null
  }
  const contactSettings = CONTACT_SETTINGS[provider]
  if (!contactSettings) {
    return `MAIL_PROVIDER "${provider}" has no contact list API`
  }
  const missing = [
    ...missingMailSettings(provider, read),
    ...contactSettings.filter((key) => isUnset(read(key))),
  ]
  if (missing.length > 0) {
    return `MAIL_PROVIDER is "${provider}" but ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} not set`
  }
  return null
}

/**
 * @returns The required variables of the provider that are not set
 */
export function missingMailSettings(
  provider: MailProviderName,
  read: (key: string) => unknown
): string[] {
  return REQUIRED_SETTINGS[provider].filter((key) => isUnset(read(key)))
}

/**
 * Refuses to start a production server that would drop mails: a provider without credentials, or
 * no sender address, would lose every mail, sign-up verifications and password resets included.
 * MAIL_PROVIDER=log is the explicit choice to log mails instead of sending them: it starts, with a
 * warning. Development and test keep the console fallback.
 *
 * @throws {Error} In production, naming the missing variables (never their values)
 */
export function assertMailSettings(
  nodeEnv: string,
  provider: MailProviderName,
  read: (key: string) => unknown,
  warn: (message: string) => void = console.warn
): void {
  if (nodeEnv !== 'production') {
    return
  }
  if (provider === 'log') {
    warn('MAIL_PROVIDER is "log": mails are written to the server log and never sent.')
    return
  }
  const missing = missingMailSettings(provider, read)
  const from = read('MAIL_FROM_ADDRESS')
  if (from === undefined || from === '') {
    missing.push('MAIL_FROM_ADDRESS')
  }
  if (missing.length > 0) {
    throw new Error(
      `MAIL_PROVIDER is "${provider}" but ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} ` +
        'not set. Set the missing variables, choose another MAIL_PROVIDER, or set ' +
        'MAIL_PROVIDER=log to log mails instead of sending them.'
    )
  }
}
