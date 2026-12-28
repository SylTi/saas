import type { MailMessage, MailProvider, MailSendResult } from '#services/types/mail_provider'
import { providerFailure } from '#services/providers/mail/mail_http'

const ENDPOINT = 'https://api.sendgrid.com/v3/mail/send'

/** SendGrid's errors come as a list */
export function errorMessages(body: Record<string, unknown>): string | undefined {
  return Array.isArray(body.errors)
    ? body.errors.map((error: { message?: string }) => error.message).join('; ')
    : undefined
}

/**
 * SendGrid v3 mail send API. https://www.twilio.com/docs/sendgrid/api-reference/mail-send/mail-send
 */
export default class SendGridProvider implements MailProvider {
  readonly name = 'sendgrid' as const

  constructor(private apiKey: string) {}

  async send(message: MailMessage, signal: AbortSignal): Promise<MailSendResult> {
    // SendGrid requires text/plain before text/html
    const content = [
      ...(message.text ? [{ type: 'text/plain', value: message.text }] : []),
      { type: 'text/html', value: message.html },
    ]
    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'authorization': `Bearer ${this.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        personalizations: [{ to: message.to.map((email) => ({ email })) }],
        from: message.from,
        reply_to: message.replyTo ? { email: message.replyTo } : undefined,
        subject: message.subject,
        content,
      }),
      signal,
    })
    if (!response.ok) {
      return providerFailure(response, errorMessages)
    }
    // The 202 answer has no body; the id comes in a header
    return { success: true, id: response.headers.get('x-message-id') ?? undefined }
  }
}
