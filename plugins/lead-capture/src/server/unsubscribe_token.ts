import { createHmac, timingSafeEqual } from 'node:crypto'

/** A lead id */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{43}$/

function signature(leadId: string, secret: string): string {
  return createHmac('sha256', secret).update(`lead-capture:unsubscribe:${leadId}`).digest('base64url')
}

function appKey(secret: string | undefined): string {
  if (!secret) {
    throw new Error('[lead-capture] APP_KEY is required to sign the unsubscribe links')
  }
  return secret
}

/**
 * `<lead id>.<HMAC-SHA256 of the id>`, keyed with APP_KEY. It does not expire: the link of an
 * old email must keep working. Changing APP_KEY invalidates every link already sent.
 */
export function createUnsubscribeToken(
  leadId: string,
  secret: string | undefined = process.env.APP_KEY
): string {
  return `${leadId}.${signature(leadId, appKey(secret))}`
}

/** The lead id of a valid token, or null */
export function verifyUnsubscribeToken(
  token: unknown,
  secret: string | undefined = process.env.APP_KEY
): string | null {
  if (typeof token !== 'string') return null
  const [leadId, sent, ...rest] = token.split('.')
  if (rest.length > 0 || !UUID_PATTERN.test(leadId ?? '') || !SIGNATURE_PATTERN.test(sent ?? '')) {
    return null
  }
  const expected = Buffer.from(signature(leadId, appKey(secret)))
  const actual = Buffer.from(sent)
  return expected.length === actual.length && timingSafeEqual(expected, actual) ? leadId : null
}

export function unsubscribeUrl(apiOrigin: string, leadId: string): string {
  const token = encodeURIComponent(createUnsubscribeToken(leadId))
  return `${apiOrigin}/api/v1/apps/lead-capture/public/unsubscribe?token=${token}`
}
