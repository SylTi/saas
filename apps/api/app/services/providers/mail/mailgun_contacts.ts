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
 */
export default class MailgunContacts implements MailContactsProvider {
  readonly name = 'mailgun' as const

  constructor(private settings: MailgunContactsSettings) {}

  private request(
    method: 'POST' | 'DELETE',
    path: string,
    form: FormData | undefined,
    signal: AbortSignal
  ): Promise<Response> {
    const { apiKey, listAddress, region } = this.settings
    return fetch(`${MAILGUN_HOSTS[region]}/v3/lists/${encodeURIComponent(listAddress)}${path}`, {
      method,
      headers: { authorization: mailgunAuthorization(apiKey) },
      body: form,
      signal,
    })
  }

  /** Creates the member, or updates it when it is on the list already (upsert) */
  private async upsert(fields: Record<string, string>, signal: AbortSignal) {
    const form = new FormData()
    for (const [name, value] of Object.entries(fields)) {
      form.append(name, value)
    }
    form.append('upsert', 'true')
    const response = await this.request('POST', '/members', form, signal)
    return contactResult(response)
  }

  add(email: string, signal: AbortSignal): Promise<MailContactResult> {
    return this.upsert({ address: email }, signal)
  }

  async remove(email: string, signal: AbortSignal): Promise<MailContactResult> {
    const response = await this.request(
      'DELETE',
      `/members/${encodeURIComponent(email)}`,
      undefined,
      signal
    )
    // 404: the address is not a member
    return contactResult(response, undefined, [404])
  }

  unsubscribe(email: string, signal: AbortSignal): Promise<MailContactResult> {
    // A member that is not subscribed gets no mail sent to the list
    return this.upsert({ address: email, subscribed: 'false' }, signal)
  }
}
