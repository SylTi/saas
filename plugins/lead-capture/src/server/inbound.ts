import { createHash, timingSafeEqual } from 'node:crypto'
import { isRecord, normalizeEmail } from './submission.js'

/** Emails one request may name */
export const INBOUND_EMAILS_MAX = 100

/**
 * The events of an email tool that mean "stop emailing this person", compared lower-cased.
 * Brevo sends `unsubscribe`, `spam` and `hard_bounce` from its marketing webhooks.
 */
export const INBOUND_STOP_EVENTS: readonly string[] = [
  'unsubscribe',
  'unsubscribed',
  'spam',
  'hard_bounce',
  'hardbounce',
  'complaint',
]

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

/**
 * The token of an `Authorization: Bearer` header, else of the `token` query parameter, for
 * tools that only let you set a URL. Compared through their digests: the same length whatever
 * was sent, so the time taken tells nothing about the token.
 */
export function isInboundAuthorized(
  expected: string,
  authorization: string | undefined,
  queryToken: unknown
): boolean {
  // A Bearer header decides alone, even malformed: the query is only for tools that send none
  const sent = /^Bearer\b/i.test(authorization ?? '')
    ? (/^Bearer\s+(\S+)\s*$/i.exec(authorization ?? '')?.[1] ?? null)
    : typeof queryToken === 'string'
      ? queryToken
      : null
  return sent !== null && timingSafeEqual(digest(sent), digest(expected))
}

/**
 * The emails to unsubscribe, normalized like those of the form and without duplicates: none
 * for an event that does not mean "stop emailing", whatever the rest of the body. Null for a
 * malformed body: not a JSON object, an `event` that is not a string, not exactly one of
 * `email` and `emails`, no email or more than INBOUND_EMAILS_MAX, or one that is not an email.
 */
export function readInboundEmails(body: unknown): string[] | null {
  if (!isRecord(body)) return null
  const { event, email, emails } = body
  if (event !== undefined && typeof event !== 'string') return null
  // Whatever else it carries: the tool may send every event to the same URL
  if (event !== undefined && !INBOUND_STOP_EVENTS.includes(event.toLowerCase())) return []
  if ((email === undefined) === (emails === undefined)) return null
  const sent: unknown = emails === undefined ? [email] : emails
  if (!Array.isArray(sent) || sent.length === 0 || sent.length > INBOUND_EMAILS_MAX) return null
  const normalized = sent.map(normalizeEmail)
  if (normalized.some((value) => value === null)) return null
  return [...new Set(normalized as string[])]
}
