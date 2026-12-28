import logger from '@adonisjs/core/services/logger'
import {
  configuredMailProvider,
  createMailContactsProvider,
} from '#services/providers/mail/mail_provider_factory'
import { parseMailNotices, type MailNotice } from '#services/providers/mail/mail_notices'
import { SEND_TIMEOUT_MS } from '#services/mail_service'
import env from '#start/env'

export type MailContactOperation = 'add' | 'remove' | 'unsubscribe'

export type MailContactOutcome =
  | { status: 'done' }
  /** The provider cannot manage contacts: nothing was called */
  | { status: 'unavailable'; reason: string }
  /** `retryable`: the provider was unreachable, timed out or answered 425, 429 or 5xx */
  | { status: 'failed'; error: string; retryable: boolean }

/**
 * The contact list of the configured mail provider (MAIL_PROVIDER and its list setting), and the
 * notices its webhooks send.
 */
export default class MailContactsService {
  private setup = createMailContactsProvider()

  /** Whether the provider manages a contact list. Always true with MAIL_PROVIDER=log */
  get available(): boolean {
    return this.setup.available
  }

  async run(operation: MailContactOperation, email: string): Promise<MailContactOutcome> {
    if (!this.setup.available) {
      return { status: 'unavailable', reason: this.setup.unavailable }
    }
    const { provider } = this.setup
    if (!provider) {
      logger.info({ operation, email }, 'Mail contact (MAIL_PROVIDER=log: nothing synced)')
      return { status: 'done' }
    }

    try {
      const result = await provider[operation](email, AbortSignal.timeout(SEND_TIMEOUT_MS))
      if (result.success) {
        return { status: 'done' }
      }
      logger.error(
        { provider: provider.name, operation, error: result.error },
        'Mail contact provider error'
      )
      return { status: 'failed', error: result.error, retryable: result.retryable }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error'
      logger.error({ provider: provider.name, operation, message }, 'Mail contact error')
      return { status: 'failed', error: message, retryable: true }
    }
  }

  /** The unsubscribes, complaints and hard bounces in a webhook payload of the provider */
  parseNotices(payload: unknown): MailNotice[] {
    return parseMailNotices(
      configuredMailProvider(),
      payload,
      env.get('SENDGRID_UNSUBSCRIBE_GROUP_ID')
    )
  }
}
