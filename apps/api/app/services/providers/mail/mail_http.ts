import type { MailAddress, MailContactResult, MailSendResult } from '#services/types/mail_provider'

/** Longest provider answer kept in an error, so a whole HTML error page never reaches the logs */
const MAX_DETAIL_LENGTH = 200

/**
 * Formats an address as `"Name" <email>`. The name is quoted so commas and other special
 * characters in it cannot be read as more addresses.
 */
export function formatAddress({ email, name }: MailAddress): string {
  if (!name) {
    return email
  }
  return `"${name.replace(/["\\]/g, '\\$&')}" <${email}>`
}

/**
 * Turns a provider's error response into a failed send.
 *
 * @param detail Picks the error message out of the provider's JSON body
 */
export async function providerFailure(
  response: Response,
  detail: (body: Record<string, unknown>) => unknown
): Promise<MailSendResult & { success: false; error: string }> {
  const answer = await response.text().catch(() => '')
  const raw = answer.trim()
  let message: unknown
  try {
    const body: unknown = JSON.parse(raw)
    message = body && typeof body === 'object' ? detail(body as Record<string, unknown>) : undefined
  } catch {
    message = raw
  }
  const text = typeof message === 'string' ? message.slice(0, MAX_DETAIL_LENGTH) : ''
  return {
    success: false,
    error: text ? `HTTP ${response.status}: ${text}` : `HTTP ${response.status}`,
  }
}

/**
 * Settles a contact call: a success on 2xx, and on the statuses that mean the change is already
 * made (a contact that is not on the list cannot be removed from it). Otherwise a failure, retryable
 * on 425 (Brevo's "Too Early"), 429 and 5xx.
 *
 * @param detail Picks the error message out of the provider's JSON body: `message` by default
 * @param alreadyDone Statuses that count as a success
 */
export async function contactResult(
  response: Response,
  detail: (body: Record<string, unknown>) => unknown = (body) => body.message,
  alreadyDone: number[] = []
): Promise<MailContactResult> {
  if (response.ok || alreadyDone.includes(response.status)) {
    await response.body?.cancel()
    return { success: true }
  }
  const failure = await providerFailure(response, detail)
  return {
    success: false,
    error: failure.error,
    retryable: response.status === 425 || response.status === 429 || response.status >= 500,
  }
}
