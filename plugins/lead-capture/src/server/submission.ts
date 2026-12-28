import {
  PAYLOAD_MAX_BYTES,
  isValidId,
  noticeText,
  type LeadCaptureSettings,
} from './settings.js'

/** Name of the hidden field: a person leaves it empty, a bot that fills every field does not */
export const HONEYPOT_FIELD = 'website'

export interface LeadSubmission {
  email: string
  source: string
  notice: string
  payload: Record<string, unknown> | null
}

export type SubmissionResult =
  | { ok: true; submission: LeadSubmission }
  | { ok: false; reason: 'honeypot' | 'email' | 'source' | 'notice' | 'payload' }

const EMAIL_MAX_LENGTH = 254
// Something@domain.tld, without spaces: the email a person types, not RFC 5322
const EMAIL_PATTERN = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/

/** NUL or a lone surrogate: Postgres refuses them in jsonb, and NUL in text */
const UNSTORABLE = /\0|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Trimmed and lower-cased, or null when it is not an email */
export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string' || UNSTORABLE.test(value)) return null
  const email = value.trim().toLowerCase()
  return email.length <= EMAIL_MAX_LENGTH && EMAIL_PATTERN.test(email) ? email : null
}

/**
 * Read the body of a submission. Anything refused is dropped silently by the route, which
 * answers 202 in every case.
 */
export function readSubmission(body: unknown, settings: LeadCaptureSettings): SubmissionResult {
  const fields = isRecord(body) ? body : {}

  const honeypot = fields[HONEYPOT_FIELD]
  if (honeypot !== undefined && honeypot !== null && honeypot !== '') {
    return { ok: false, reason: 'honeypot' }
  }

  const email = normalizeEmail(fields.email)
  if (!email) return { ok: false, reason: 'email' }

  const { source, notice } = fields
  if (!isValidId(source) || !settings.sources.includes(source)) {
    return { ok: false, reason: 'source' }
  }

  const anyNotice = Object.keys(settings.notices).length === 0
  if (!isValidId(notice) || (!anyNotice && noticeText(settings, notice) === null)) {
    return { ok: false, reason: 'notice' }
  }

  const payload = fields.payload ?? null
  if (payload !== null) {
    if (!isRecord(payload)) return { ok: false, reason: 'payload' }
    let unstorable = false
    const json = JSON.stringify(payload, (key: string, value: unknown) => {
      if (UNSTORABLE.test(key) || (typeof value === 'string' && UNSTORABLE.test(value))) {
        unstorable = true
      }
      return value
    })
    if (unstorable || Buffer.byteLength(json, 'utf8') > PAYLOAD_MAX_BYTES) {
      return { ok: false, reason: 'payload' }
    }
  }

  return { ok: true, submission: { email, source, notice, payload } }
}
