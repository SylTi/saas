import { Resend } from 'resend'
import type { MailMessage, MailProvider, MailSendResult } from '#services/types/mail_provider'
import { formatAddress } from '#services/providers/mail/mail_http'

/**
 * Resend, through its SDK. https://resend.com/docs/api-reference/emails/send-email
 */
export default class ResendProvider implements MailProvider {
  readonly name = 'resend' as const
  private client: Resend

  constructor(apiKey: string) {
    this.client = new Resend(apiKey)
  }

  async send(message: MailMessage, signal: AbortSignal): Promise<MailSendResult> {
    const { data, error } = await this.client.emails.send(
      {
        from: formatAddress(message.from),
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
        replyTo: message.replyTo,
      },
      { signal }
    )
    if (error) {
      return { success: false, error: error.message }
    }
    return { success: true, id: data?.id }
  }
}
