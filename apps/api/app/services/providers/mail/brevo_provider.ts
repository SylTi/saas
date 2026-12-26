import type { MailMessage, MailProvider, MailSendResult } from '#services/types/mail_provider'
import { providerFailure } from '#services/providers/mail/mail_http'

const ENDPOINT = 'https://api.brevo.com/v3/smtp/email'

/**
 * Brevo transactional email API. https://developers.brevo.com/reference/sendtransacemail
 */
export default class BrevoProvider implements MailProvider {
  readonly name = 'brevo' as const

  constructor(private apiKey: string) {}

  async send(message: MailMessage, signal: AbortSignal): Promise<MailSendResult> {
    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'api-key': this.apiKey,
        'content-type': 'application/json',
        'accept': 'application/json',
      },
      body: JSON.stringify({
        sender: message.from,
        to: message.to.map((email) => ({ email })),
        subject: message.subject,
        htmlContent: message.html,
        textContent: message.text,
        replyTo: message.replyTo ? { email: message.replyTo } : undefined,
      }),
      signal,
    })
    if (!response.ok) {
      return providerFailure(response, (body) => body.message)
    }
    const body = (await response.json()) as { messageId?: string }
    return { success: true, id: body.messageId }
  }
}
