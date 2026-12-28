import env from '#start/env'
import type { MailContactsProvider, MailProvider } from '#services/types/mail_provider'
import {
  DEFAULT_MAIL_PROVIDER,
  contactsUnavailableReason,
  missingMailSettings,
  type MailProviderName,
} from '#services/providers/mail/mail_settings'
import ResendProvider from '#services/providers/mail/resend_provider'
import BrevoProvider from '#services/providers/mail/brevo_provider'
import MailgunProvider from '#services/providers/mail/mailgun_provider'
import PostmarkProvider from '#services/providers/mail/postmark_provider'
import SendGridProvider from '#services/providers/mail/sendgrid_provider'
import SesProvider from '#services/providers/mail/ses_provider'
import SmtpProvider from '#services/providers/mail/smtp_provider'
import BrevoContacts from '#services/providers/mail/brevo_contacts'
import MailgunContacts from '#services/providers/mail/mailgun_contacts'
import ResendContacts from '#services/providers/mail/resend_contacts'
import SendGridContacts from '#services/providers/mail/sendgrid_contacts'
import SesContacts from '#services/providers/mail/ses_contacts'

export function configuredMailProvider(): MailProviderName {
  return env.get('MAIL_PROVIDER', DEFAULT_MAIL_PROVIDER)
}

/**
 * Create the mail provider selected by the MAIL_PROVIDER env var.
 *
 * @returns null for MAIL_PROVIDER=log, or when the provider's required variables are not set: mails
 * are then logged to the console. start/env.ts refuses missing variables in production.
 */
export function createMailProvider(name = configuredMailProvider()): MailProvider | null {
  const missing = missingMailSettings(name, (key) => env.get(key))
  if (missing.length > 0) {
    console.warn(
      `Mail provider "${name}" is not configured (${missing.join(', ')} not set). ` +
        'Emails will be logged to console instead.'
    )
    return null
  }

  // The required variables are set: missingMailSettings checked them
  const required = (key: string): string => env.get(key) as string

  switch (name) {
    case 'log':
      return null
    case 'resend':
      return new ResendProvider(required('RESEND_API_KEY'))
    case 'brevo':
      return new BrevoProvider(required('BREVO_API_KEY'))
    case 'mailgun':
      return new MailgunProvider({
        apiKey: required('MAILGUN_API_KEY'),
        domain: required('MAILGUN_DOMAIN'),
        region: env.get('MAILGUN_REGION', 'us'),
      })
    case 'postmark':
      return new PostmarkProvider({
        serverToken: required('POSTMARK_SERVER_TOKEN'),
        messageStream: env.get('POSTMARK_MESSAGE_STREAM', 'outbound'),
      })
    case 'sendgrid':
      return new SendGridProvider(required('SENDGRID_API_KEY'))
    case 'ses':
      return new SesProvider({
        region: required('SES_REGION'),
        accessKeyId: required('SES_ACCESS_KEY_ID'),
        secretAccessKey: required('SES_SECRET_ACCESS_KEY'),
      })
    case 'smtp':
      return new SmtpProvider({
        host: required('SMTP_HOST'),
        port: env.get('SMTP_PORT', 587),
        secure: env.get('SMTP_SECURE', false),
        username: env.get('SMTP_USERNAME'),
        password: env.get('SMTP_PASSWORD'),
      })
    default:
      throw new Error(`Unknown mail provider: ${name as string}`)
  }
}

/**
 * The contact list operations of the provider selected by MAIL_PROVIDER, on the list its settings
 * choose.
 *
 * @returns `provider` null for MAIL_PROVIDER=log: the calls are logged. `unavailable` says why
 * the provider cannot manage contacts (no list API, or a setting not set)
 */
export function createMailContactsProvider(
  name = configuredMailProvider()
):
  | { available: true; provider: MailContactsProvider | null }
  | { available: false; unavailable: string } {
  const unavailable = contactsUnavailableReason(name, (key) => env.get(key))
  if (unavailable) {
    return { available: false, unavailable }
  }
  return { available: true, provider: contactsProvider(name) }
}

/** The settings are set: contactsUnavailableReason checked them */
function contactsProvider(name: MailProviderName): MailContactsProvider | null {
  const required = (key: string): string => env.get(key) as string

  switch (name) {
    case 'log':
      return null
    case 'resend':
      return new ResendContacts(required('RESEND_API_KEY'), required('RESEND_SEGMENT_ID'))
    case 'brevo':
      return new BrevoContacts(required('BREVO_API_KEY'), env.get('BREVO_LIST_ID')!)
    case 'mailgun':
      return new MailgunContacts({
        apiKey: required('MAILGUN_API_KEY'),
        listAddress: required('MAILGUN_LIST_ADDRESS'),
        region: env.get('MAILGUN_REGION', 'us'),
      })
    case 'sendgrid':
      return new SendGridContacts({
        apiKey: required('SENDGRID_API_KEY'),
        listId: required('SENDGRID_LIST_ID'),
        unsubscribeGroupId: env.get('SENDGRID_UNSUBSCRIBE_GROUP_ID')!,
      })
    case 'ses':
      return new SesContacts(
        {
          region: required('SES_REGION'),
          accessKeyId: required('SES_ACCESS_KEY_ID'),
          secretAccessKey: required('SES_SECRET_ACCESS_KEY'),
        },
        required('SES_CONTACT_LIST_NAME')
      )
    default:
      // postmark and smtp have no list API: contactsUnavailableReason refused them
      throw new Error(`Mail provider without contacts: ${name}`)
  }
}
