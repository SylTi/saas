import type { MailContactResult, MailContactsProvider } from '#services/types/mail_provider'
import { contactResult } from '#services/providers/mail/mail_http'

const API = 'https://api.brevo.com/v3'

/**
 * Brevo contacts, on the list BREVO_LIST_ID.
 * - https://developers.brevo.com/reference/createcontact
 * - https://developers.brevo.com/reference/removecontactfromlist
 */
export default class BrevoContacts implements MailContactsProvider {
  readonly name = 'brevo' as const

  constructor(
    private apiKey: string,
    private listId: number
  ) {}

  private post(path: string, body: unknown, signal: AbortSignal): Promise<Response> {
    return fetch(`${API}${path}`, {
      method: 'POST',
      headers: {
        'api-key': this.apiKey,
        'content-type': 'application/json',
        'accept': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    })
  }

  async add(email: string, signal: AbortSignal): Promise<MailContactResult> {
    // updateEnabled adds an existing contact to the list instead of refusing it
    const response = await this.post(
      '/contacts',
      { email, listIds: [this.listId], updateEnabled: true },
      signal
    )
    return contactResult(response)
  }

  async remove(email: string, signal: AbortSignal): Promise<MailContactResult> {
    // An address that is not on the list comes back in "failure" of a 201 answer
    const response = await this.post(
      `/contacts/lists/${this.listId}/contacts/remove`,
      { emails: [email] },
      signal
    )
    return contactResult(response)
  }

  async unsubscribe(email: string, signal: AbortSignal): Promise<MailContactResult> {
    // Blocklists the contact for emails, creating it when Brevo does not know it yet
    const response = await this.post(
      '/contacts',
      { email, emailBlacklisted: true, updateEnabled: true },
      signal
    )
    return contactResult(response)
  }
}
