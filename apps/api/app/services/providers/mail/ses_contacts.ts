import type { MailContactResult, MailContactsProvider } from '#services/types/mail_provider'
import { contactResult } from '#services/providers/mail/mail_http'
import {
  awsUriEncode,
  sesErrorDetail,
  sesErrorType,
  signSesRequest,
  type SesSettings,
} from '#services/providers/mail/ses_provider'

/**
 * Amazon SES API v2 contact list management, on the list SES_CONTACT_LIST_NAME, signed without
 * the AWS SDK.
 * - https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_CreateContact.html
 * - https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_UpdateContact.html
 * - https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_DeleteContact.html
 */
export default class SesContacts implements MailContactsProvider {
  readonly name = 'ses' as const

  constructor(
    private settings: SesSettings,
    private listName: string
  ) {}

  private async request(
    method: 'POST' | 'PUT' | 'DELETE',
    email: string | null,
    body: unknown,
    signal: AbortSignal
  ): Promise<Response> {
    const host = `email.${this.settings.region}.amazonaws.com`
    const contacts = `/v2/email/contact-lists/${awsUriEncode(this.listName)}/contacts`
    const path = email === null ? contacts : `${contacts}/${awsUriEncode(email)}`
    const contentType = 'application/json'
    const payload = body === undefined ? '' : JSON.stringify(body)
    const signed = signSesRequest(this.settings, {
      method,
      host,
      path,
      body: payload,
      contentType,
      now: new Date(),
    })
    return fetch(`https://${host}${path}`, {
      method,
      headers: { 'content-type': contentType, ...signed },
      body: body === undefined ? undefined : payload,
      signal,
    })
  }

  private settle(response: Response, alreadyDone: number[] = []): Promise<MailContactResult> {
    return contactResult(response, sesErrorDetail(response), alreadyDone)
  }

  async add(email: string, signal: AbortSignal): Promise<MailContactResult> {
    const response = await this.request('POST', null, { EmailAddress: email }, signal)
    if (sesErrorType(response) === 'AlreadyExistsException') {
      await response.body?.cancel()
      return { success: true }
    }
    return this.settle(response)
  }

  async remove(email: string, signal: AbortSignal): Promise<MailContactResult> {
    const response = await this.request('DELETE', email, undefined, signal)
    // 404 NotFoundException: the address is not on the list
    return this.settle(response, [404])
  }

  async unsubscribe(email: string, signal: AbortSignal): Promise<MailContactResult> {
    // UnsubscribeAll: the contact gets no mail sent through the list's subscription management
    const response = await this.request('PUT', email, { UnsubscribeAll: true }, signal)
    if (response.status !== 404) {
      return this.settle(response)
    }
    await response.body?.cancel()
    // Not on the list yet: add it unsubscribed, so a later import keeps it out
    const created = await this.request(
      'POST',
      null,
      { EmailAddress: email, UnsubscribeAll: true },
      signal
    )
    return this.settle(created)
  }
}
