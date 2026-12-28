import type { MailMessage, MailProvider, MailSendResult } from '#services/types/mail_provider'
import { formatAddress, providerFailure } from '#services/providers/mail/mail_http'

export interface MailgunSettings {
  apiKey: string
  /** The sending domain, as set up in Mailgun */
  domain: string
  /** Where the domain was created: its region must match the API host */
  region: 'us' | 'eu'
}

export const MAILGUN_HOSTS = { us: 'https://api.mailgun.net', eu: 'https://api.eu.mailgun.net' }

export function mailgunAuthorization(apiKey: string): string {
  return `Basic ${Buffer.from(`api:${apiKey}`).toString('base64')}`
}

/**
 * Mailgun messages API.
 * https://documentation.mailgun.com/docs/mailgun/api-reference/send/mailgun/messages/post-v3--domain-name--messages
 */
export default class MailgunProvider implements MailProvider {
  readonly name = 'mailgun' as const

  constructor(private settings: MailgunSettings) {}

  async send(message: MailMessage, signal: AbortSignal): Promise<MailSendResult> {
    const { apiKey, domain, region } = this.settings
    const form = new FormData()
    form.append('from', formatAddress(message.from))
    for (const address of message.to) {
      form.append('to', address)
    }
    form.append('subject', message.subject)
    form.append('html', message.html)
    if (message.text) {
      form.append('text', message.text)
    }
    if (message.replyTo) {
      // Headers are set with the "h:" prefix
      form.append('h:Reply-To', message.replyTo)
    }

    const response = await fetch(
      `${MAILGUN_HOSTS[region]}/v3/${encodeURIComponent(domain)}/messages`,
      {
        method: 'POST',
        headers: { authorization: mailgunAuthorization(apiKey) },
        body: form,
        signal,
      }
    )
    if (!response.ok) {
      return providerFailure(response, (body) => body.message)
    }
    const body = (await response.json()) as { id?: string }
    return { success: true, id: body.id }
  }
}
