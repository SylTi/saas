import type { MailMessage, MailProvider, MailSendResult } from '#services/types/mail_provider'
import { formatAddress, providerFailure } from '#services/providers/mail/mail_http'

const ENDPOINT = 'https://api.postmarkapp.com/email'

export interface PostmarkSettings {
  serverToken: string
  /** The transactional stream of the server */
  messageStream: string
}

/**
 * Postmark email API. https://postmarkapp.com/developer/api/email-api
 */
export default class PostmarkProvider implements MailProvider {
  readonly name = 'postmark' as const

  constructor(private settings: PostmarkSettings) {}

  async send(message: MailMessage, signal: AbortSignal): Promise<MailSendResult> {
    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'x-postmark-server-token': this.settings.serverToken,
        'content-type': 'application/json',
        'accept': 'application/json',
      },
      body: JSON.stringify({
        From: formatAddress(message.from),
        To: message.to.join(', '),
        Subject: message.subject,
        HtmlBody: message.html,
        TextBody: message.text,
        ReplyTo: message.replyTo,
        MessageStream: this.settings.messageStream,
      }),
      signal,
    })
    if (!response.ok) {
      return providerFailure(response, (body) => body.Message)
    }
    const body = (await response.json()) as { MessageID?: string }
    return { success: true, id: body.MessageID }
  }
}
