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

/**
 * Outcome of a contact call. `retryable` marks the failures that may pass later (HTTP 425, 429 or 5xx).
 */
export type MailContactResult =
  { success: true } | { success: false; error: string; retryable: boolean }

/**
 * Contact list operations of a provider, on the list chosen by its settings (BREVO_LIST_ID, ...)
 */
export interface MailContactsProvider {
  readonly name: MailProviderName

  /** Puts the address on the list. Succeeds when it is there already */
  add(email: string, signal: AbortSignal): Promise<MailContactResult>

  /** Takes the address off the list. Succeeds when it was not on it */
  remove(email: string, signal: AbortSignal): Promise<MailContactResult>

  /** Marks the address unsubscribed with the provider, so its campaigns never reach it again */
  unsubscribe(email: string, signal: AbortSignal): Promise<MailContactResult>
}
