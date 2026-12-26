import type { MailProviderName } from '#services/providers/mail/mail_settings'

export interface MailAddress {
  email: string
  name?: string
}

/**
 * A mail ready to be handed to a provider
 */
export interface MailMessage {
  from: MailAddress
  to: string[]
  subject: string
  html: string
  text?: string
  replyTo?: string
}

export interface MailSendResult {
  success: boolean
  /** The provider's message id */
  id?: string
  error?: string
}

/**
 * Interface every mail provider implements
 */
export interface MailProvider {
  readonly name: MailProviderName

  /**
   * Hands the mail to the provider.
   * Returns a failure when the provider refuses the mail; throws when it cannot be reached.
   */
  send(message: MailMessage, signal: AbortSignal): Promise<MailSendResult>
}
