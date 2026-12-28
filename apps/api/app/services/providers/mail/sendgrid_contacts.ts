import type { MailContactResult, MailContactsProvider } from '#services/types/mail_provider'
import { contactResult } from '#services/providers/mail/mail_http'
import { errorMessages } from '#services/providers/mail/sendgrid_provider'

const API = 'https://api.sendgrid.com/v3'

export interface SendGridContactsSettings {
  apiKey: string
  listId: string
  /** The unsubscribe group the campaigns of the list use */
  unsubscribeGroupId: number
}

/**
 * SendGrid Marketing Campaigns contacts, on the list SENDGRID_LIST_ID, unsubscribed through the
 * unsubscribe group SENDGRID_UNSUBSCRIBE_GROUP_ID.
 * - https://www.twilio.com/docs/sendgrid/api-reference/contacts/add-or-update-a-contact
 * - https://www.twilio.com/docs/sendgrid/api-reference/contacts/get-contacts-by-emails
 * - https://www.twilio.com/docs/sendgrid/api-reference/lists/remove-contacts-from-a-list
 * - https://www.twilio.com/docs/sendgrid/api-reference/suppressions-suppressions/add-suppressions-to-a-suppression-group
 */
export default class SendGridContacts implements MailContactsProvider {
  readonly name = 'sendgrid' as const

  constructor(private settings: SendGridContactsSettings) {}

  private request(
    method: 'POST' | 'PUT' | 'DELETE',
    path: string,
    body: unknown,
    signal: AbortSignal
  ): Promise<Response> {
    return fetch(`${API}${path}`, {
      method,
      headers: {
        'authorization': `Bearer ${this.settings.apiKey}`,
        'content-type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    })
  }

  async add(email: string, signal: AbortSignal): Promise<MailContactResult> {
    // 202: SendGrid queues the import
    const response = await this.request(
      'PUT',
      '/marketing/contacts',
      { list_ids: [this.settings.listId], contacts: [{ email }] },
      signal
    )
    return contactResult(response, errorMessages)
  }

  async remove(email: string, signal: AbortSignal): Promise<MailContactResult> {
    // The list takes contact ids: look the address up first
    const search = await this.request(
      'POST',
      '/marketing/contacts/search/emails',
      { emails: [email] },
      signal
    )
    if (search.status === 404) {
      // No contact has the address, so it is on no list
      await search.body?.cancel()
      return { success: true }
    }
    if (!search.ok) {
      return contactResult(search, errorMessages)
    }
    const found = (await search.json()) as {
      result?: Record<string, { contact?: { id?: string } }>
    }
    const id = (found.result?.[email] ?? found.result?.[email.toLowerCase()])?.contact?.id
    if (!id) {
      return { success: true }
    }

    const response = await this.request(
      'DELETE',
      `/marketing/lists/${encodeURIComponent(this.settings.listId)}/contacts?contact_ids=${encodeURIComponent(id)}`,
      undefined,
      signal
    )
    return contactResult(response, errorMessages)
  }

  async unsubscribe(email: string, signal: AbortSignal): Promise<MailContactResult> {
    // SendGrid lists have no subscription state: the group suppression keeps the address out of
    // every mail sent with the group, and only those
    const response = await this.request(
      'POST',
      `/asm/groups/${this.settings.unsubscribeGroupId}/suppressions`,
      { recipient_emails: [email] },
      signal
    )
    return contactResult(response, errorMessages)
  }
}
