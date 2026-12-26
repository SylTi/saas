import nodemailer, { type Transporter } from 'nodemailer'
import type { MailMessage, MailProvider, MailSendResult } from '#services/types/mail_provider'
import { formatAddress } from '#services/providers/mail/mail_http'

export interface SmtpSettings {
  host: string
  port: number
  /** TLS from the start of the connection (port 465). Otherwise STARTTLS is used when offered */
  secure: boolean
  username?: string
  password?: string
}

/**
 * Any SMTP server, through Nodemailer. https://nodemailer.com/smtp/
 */
export default class SmtpProvider implements MailProvider {
  readonly name = 'smtp' as const
  private transporter: Transporter

  constructor(settings: SmtpSettings) {
    this.transporter = nodemailer.createTransport({
      host: settings.host,
      port: settings.port,
      secure: settings.secure,
      auth: settings.username ? { user: settings.username, pass: settings.password } : undefined,
    })
  }

  async send(message: MailMessage, signal: AbortSignal): Promise<MailSendResult> {
    // Nodemailer takes no abort signal: stop waiting when it fires
    const info = await new Promise<{ messageId: string }>((resolve, reject) => {
      signal.throwIfAborted()
      const abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      this.transporter
        .sendMail({
          from: formatAddress(message.from),
          to: message.to,
          subject: message.subject,
          html: message.html,
          text: message.text,
          replyTo: message.replyTo,
        })
        .then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', abort))
    })
    return { success: true, id: info.messageId }
  }
}
