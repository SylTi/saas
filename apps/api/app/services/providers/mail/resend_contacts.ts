import type { MailContactResult, MailContactsProvider } from '#services/types/mail_provider'
import { contactResult } from '#services/providers/mail/mail_http'

const API = 'https://api.resend.com'

/**
 * Resend contacts, in the segment RESEND_SEGMENT_ID (segments replaced audiences).
 * - https://resend.com/docs/api-reference/contacts/create-contact
 * - https://resend.com/docs/api-reference/contacts/update-contact
 * - https://resend.com/docs/api-reference/contacts/add-contact-to-segment
 * - https://resend.com/docs/api-reference/contacts/delete-contact-segment
 */
export default class ResendContacts implements MailContactsProvider {
  readonly name = 'resend' as const

  constructor(
    private apiKey: string,
    private segmentId: string
  ) {}

  private request(
    method: 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body: unknown,
    signal: AbortSignal
  ): Promise<Response> {
    return fetch(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    })
  }

  private contactPath(email: string): string {
    return `/contacts/${encodeURIComponent(email)}`
  }

  async add(email: string, signal: AbortSignal): Promise<MailContactResult> {
    const response = await this.request(
      'POST',
      `${this.contactPath(email)}/segments/${encodeURIComponent(this.segmentId)}`,
      undefined,
      signal
    )
    if (response.status !== 404) {
      return contactResult(response)
    }
    await response.body?.cancel()
    // Unknown to Resend: a new contact joins the segment as it is created
    const created = await this.request(
      'POST',
      '/contacts',
      { email, segments: [{ id: this.segmentId }] },
      signal
    )
    return contactResult(created)
  }

  async remove(email: string, signal: AbortSignal): Promise<MailContactResult> {
    const response = await this.request(
      'DELETE',
      `${this.contactPath(email)}/segments/${encodeURIComponent(this.segmentId)}`,
      undefined,
      signal
    )
    // 404: no such contact, so it is in no segment
    return contactResult(response, undefined, [404])
  }

  async unsubscribe(email: string, signal: AbortSignal): Promise<MailContactResult> {
    // The global status: no broadcast reaches an unsubscribed contact
    const response = await this.request(
      'PATCH',
      this.contactPath(email),
      { unsubscribed: true },
      signal
    )
    if (response.status !== 404) {
      return contactResult(response)
    }
    await response.body?.cancel()
    // Unknown to Resend: create it unsubscribed, so a later import keeps it out
    const created = await this.request('POST', '/contacts', { email, unsubscribed: true }, signal)
    return contactResult(created)
  }
}
