import type { MailContactResult, MailContactsProvider } from '#services/types/mail_provider'
import { contactResult } from '#services/providers/mail/mail_http'
import { MAILGUN_HOSTS, mailgunAuthorization } from '#services/providers/mail/mailgun_provider'

export interface MailgunContactsSettings {
  apiKey: string
  /** The address of the mailing list, as created in Mailgun */
  listAddress: string
  /** Where the account's data lives: its region must match the API host */
  region: 'us' | 'eu'
}

/**
 * Mailgun mailing list members, on the list MAILGUN_LIST_ADDRESS.
 * https://documentation.mailgun.com/docs/mailgun/api-reference/send/mailgun/mailing-lists
 * https://documentation.mailgun.com/docs/mailgun/api-reference/send/mailgun/mailing-lists/put-lists-list_address-members-member_address
 */
export default class MailgunContacts implements MailContactsProvider {
  readonly name = 'mailgun' as const

  constructor(private settings: MailgunContactsSettings) {}

  private request(
    method: 'POST' | 'PUT' | 'DELETE',
    path: string,
    fields: Record<string, string> | undefined,
    signal: AbortSignal
  ): Promise<Response> {
    const { apiKey, listAddress, region } = this.settings
    let form: FormData | undefined
    if (fields) {
      form = new FormData()
      for (const [name, value] of Object.entries(fields)) {
        form.append(name, value)
      }
    }
    return fetch(`${MAILGUN_HOSTS[region]}/v3/lists/${encodeURIComponent(listAddress)}${path}`, {
      method,
      headers: { authorization: mailgunAuthorization(apiKey) },
      body: form,
      signal,
    })
  }

  private memberPath(email: string): string {
    return `/members/${encodeURIComponent(email)}`
  }

  async add(email: string, signal: AbortSignal): Promise<MailContactResult> {
    // An update leaves the properties it does not send unchanged: an unsubscribed member stays so
    const updated = await this.request('PUT', this.memberPath(email), { address: email }, signal)
    if (updated.status !== 404) {
      return contactResult(updated)
    }
    await updated.body?.cancel()
    // Not a member yet: create it, subscribed by default
    const created = await this.request('POST', '/members', { address: email }, signal)
    return contactResult(created)
  }

  async remove(email: string, signal: AbortSignal): Promise<MailContactResult> {
    const response = await this.request('DELETE', this.memberPath(email), undefined, signal)
    // 404: the address is not a member
    return contactResult(response, undefined, [404])
  }

  async unsubscribe(email: string, signal: AbortSignal): Promise<MailContactResult> {
    // A member that is not subscribed gets no mail sent to the list. The upsert creates it when it
    // is not a member yet
    const response = await this.request(
      'POST',
      '/members',
      { address: email, subscribed: 'false', upsert: 'true' },
      signal
    )
    return contactResult(response)
  }
}
