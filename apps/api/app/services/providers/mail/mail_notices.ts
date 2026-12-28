/**
 * Reads the notices a mail provider posts to a webhook: unsubscribes, spam complaints and hard
 * bounces, as a list of addresses with the reason. Only parses: authenticating the request is
 * the caller's job. A payload that is malformed or about something else gives an empty list.
 */

import type { MailProviderName } from '#services/providers/mail/mail_settings'

export type MailNoticeReason = 'unsubscribed' | 'complained' | 'bounced'

export interface MailNotice {
  email: string
  reason: MailNoticeReason
}

type Json = Record<string, unknown>

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function objects(value: unknown): Json[] {
  return (Array.isArray(value) ? value : [value]).filter(isObject)
}

function notice(email: unknown, reason: MailNoticeReason): MailNotice[] {
  if (typeof email !== 'string') {
    return []
  }
  const address = email.trim()
  return address.includes('@') ? [{ email: address, reason }] : []
}

/** The addresses of a list of `{ emailAddress }` (SES) */
function addresses(value: unknown, reason: MailNoticeReason): MailNotice[] {
  return objects(value).flatMap((recipient) => notice(recipient.emailAddress, reason))
}

/**
 * Brevo marketing and transactional webhooks: one event per request.
 * https://developers.brevo.com/docs/marketing-webhooks
 * https://developers.brevo.com/docs/transactional-webhooks
 */
function brevo(payload: unknown): MailNotice[] {
  return objects(payload).flatMap((event) => {
    switch (event.event) {
      case 'unsubscribe': // Marketing
      case 'unsubscribed': // Transactional
        return notice(event.email, 'unsubscribed')
      case 'spam':
        return notice(event.email, 'complained')
      case 'hard_bounce':
        return notice(event.email, 'bounced')
      default:
        return []
    }
  })
}

/**
 * Mailgun webhooks: the event, alone or under "event-data" next to the signature.
 * https://documentation.mailgun.com/docs/mailgun/user-manual/webhooks/webhook-payloads
 */
function mailgun(payload: unknown): MailNotice[] {
  if (!isObject(payload)) {
    return []
  }
  const event = isObject(payload['event-data']) ? payload['event-data'] : payload
  switch (event.event) {
    case 'unsubscribed':
      return notice(event.recipient, 'unsubscribed')
    case 'complained':
      return notice(event.recipient, 'complained')
    case 'failed':
      return event.severity === 'permanent' ? notice(event.recipient, 'bounced') : []
    default:
      return []
  }
}

/**
 * Postmark bounce, spam complaint and subscription change webhooks.
 * https://postmarkapp.com/developer/webhooks/bounce-webhook
 * https://postmarkapp.com/developer/webhooks/spam-complaint-webhook
 * https://postmarkapp.com/developer/webhooks/subscription-change-webhook
 */
function postmark(payload: unknown): MailNotice[] {
  if (!isObject(payload)) {
    return []
  }
  switch (payload.RecordType) {
    case 'Bounce':
      return payload.Type === 'HardBounce' ? notice(payload.Email, 'bounced') : []
    case 'SpamComplaint':
      return notice(payload.Email, 'complained')
    case 'SubscriptionChange': {
      // SuppressSending false is a reactivation
      if (payload.SuppressSending !== true) {
        return []
      }
      const reason: Record<string, MailNoticeReason> = {
        ManualSuppression: 'unsubscribed',
        SpamComplaint: 'complained',
        HardBounce: 'bounced',
      }
      const suppression = reason[String(payload.SuppressionReason)]
      return suppression ? notice(payload.Recipient, suppression) : []
    }
    default:
      return []
  }
}

/**
 * Resend webhooks.
 * https://resend.com/docs/webhooks/emails/bounced
 * https://resend.com/docs/webhooks/emails/complained
 * https://resend.com/docs/webhooks/contacts/updated
 */
function resend(payload: unknown): MailNotice[] {
  if (!isObject(payload) || !isObject(payload.data)) {
    return []
  }
  const { data } = payload
  const recipients = Array.isArray(data.to) ? data.to : [data.to]
  switch (payload.type) {
    case 'email.bounced':
      return isObject(data.bounce) && data.bounce.type === 'Permanent'
        ? recipients.flatMap((email) => notice(email, 'bounced'))
        : []
    case 'email.complained':
      return recipients.flatMap((email) => notice(email, 'complained'))
    case 'contact.updated':
      return data.unsubscribed === true ? notice(data.email, 'unsubscribed') : []
    default:
      return []
  }
}

/**
 * SendGrid Event Webhook: a list of events.
 * https://www.twilio.com/docs/sendgrid/for-developers/tracking-events/event
 */
function sendgrid(payload: unknown, unsubscribeGroupId?: number): MailNotice[] {
  return objects(payload).flatMap((event) => {
    switch (event.event) {
      case 'unsubscribe':
        return notice(event.email, 'unsubscribed')
      case 'group_unsubscribe':
        // Leaving another group says nothing about the list
        return unsubscribeGroupId === undefined || event.asm_group_id === unsubscribeGroupId
          ? notice(event.email, 'unsubscribed')
          : []
      case 'spamreport':
        return notice(event.email, 'complained')
      case 'bounce':
        // "blocked" is a soft bounce: the server may accept the address later
        return event.type === 'blocked' ? [] : notice(event.email, 'bounced')
      default:
        return []
    }
  })
}

/**
 * Amazon SES notifications and event publishing, through SNS (the SES message is the "Message"
 * string of the SNS notification) or as the bare SES message.
 * https://docs.aws.amazon.com/ses/latest/dg/notification-contents.html
 * https://docs.aws.amazon.com/ses/latest/dg/event-publishing-retrieving-sns-contents.html
 * https://docs.aws.amazon.com/sns/latest/dg/http-notification-json.html
 */
function ses(payload: unknown): MailNotice[] {
  if (!isObject(payload)) {
    return []
  }
  if (payload.Type === 'Notification' && typeof payload.Message === 'string') {
    return ses(parseJson(payload.Message))
  }
  switch (payload.notificationType ?? payload.eventType) {
    case 'Bounce': {
      const bounce = isObject(payload.bounce) ? payload.bounce : {}
      if (bounce.bounceType !== 'Permanent') {
        return []
      }
      return addresses(bounce.bouncedRecipients, 'bounced')
    }
    case 'Complaint':
      return isObject(payload.complaint)
        ? addresses(payload.complaint.complainedRecipients, 'complained')
        : []
    case 'Subscription': {
      const subscription = isObject(payload.subscription) ? payload.subscription : {}
      const preferences = isObject(subscription.newTopicPreferences)
        ? subscription.newTopicPreferences
        : {}
      const mail = isObject(payload.mail) ? payload.mail : {}
      return preferences.unsubscribeAll === true && Array.isArray(mail.destination)
        ? mail.destination.flatMap((email) => notice(email, 'unsubscribed'))
        : []
    }
    default:
      return []
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

type Parser = (payload: unknown, unsubscribeGroupId?: number) => MailNotice[]

const PARSERS: Record<MailProviderName, Parser | null> = {
  brevo,
  mailgun,
  postmark,
  resend,
  sendgrid,
  ses,
  // Neither sends webhooks
  smtp: null,
  log: null,
}

/**
 * The notices in a webhook payload of the provider.
 *
 * @param payload The parsed JSON body, or the raw body as a string (SNS posts text/plain)
 * @param unsubscribeGroupId SendGrid: only the group_unsubscribe events of this group count
 * @returns Never throws: an empty list for anything malformed or unrelated
 */
export function parseMailNotices(
  provider: MailProviderName,
  payload: unknown,
  unsubscribeGroupId?: number
): MailNotice[] {
  const parse = PARSERS[provider]
  if (!parse) {
    return []
  }
  try {
    return parse(typeof payload === 'string' ? parseJson(payload) : payload, unsubscribeGroupId)
  } catch {
    return []
  }
}
