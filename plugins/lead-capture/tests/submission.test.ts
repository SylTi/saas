import { describe, expect, it } from 'vitest'
import { PAYLOAD_MAX_BYTES, readSettings } from '../src/server/settings.js'
import { normalizeEmail, readSubmission } from '../src/server/submission.js'

const settings = readSettings({ LEAD_CAPTURE_SOURCES: 'calculator' })
const valid = { email: ' Jane@Example.COM ', source: 'calculator', notice: 'v1' }

describe('readSubmission', () => {
  it('normalizes the email and keeps the payload', () => {
    expect(readSubmission({ ...valid, payload: { hours: 3 } }, settings)).toEqual({
      ok: true,
      submission: {
        email: 'jane@example.com',
        source: 'calculator',
        notice: 'v1',
        payload: { hours: 3 },
      },
    })
  })

  it('refuses a filled honeypot', () => {
    expect(readSubmission({ ...valid, website: 'https://spam.example' }, settings)).toEqual({
      ok: false,
      reason: 'honeypot',
    })
    expect(readSubmission({ ...valid, website: '' }, settings).ok).toBe(true)
  })

  it('refuses a source outside the allow-list', () => {
    expect(readSubmission({ ...valid, source: 'other' }, settings)).toEqual({
      ok: false,
      reason: 'source',
    })
    expect(readSubmission(valid, readSettings({})).ok).toBe(false)
  })

  it('refuses a payload over the cap or that is not an object', () => {
    const big = { text: 'x'.repeat(PAYLOAD_MAX_BYTES) }
    expect(readSubmission({ ...valid, payload: big }, settings)).toEqual({
      ok: false,
      reason: 'payload',
    })
    expect(readSubmission({ ...valid, payload: [1, 2] }, settings).ok).toBe(false)
    expect(readSubmission({ ...valid, payload: 'text' }, settings).ok).toBe(false)
  })

  it('refuses an unknown notice when the notices are configured', () => {
    const withNotices = readSettings({
      LEAD_CAPTURE_SOURCES: 'calculator',
      LEAD_CAPTURE_NOTICES: '{"v2":"Newsletter"}',
    })
    expect(readSubmission(valid, withNotices)).toEqual({ ok: false, reason: 'notice' })
    expect(readSubmission({ ...valid, notice: 'v2' }, withNotices).ok).toBe(true)
    expect(readSubmission({ ...valid, notice: '' }, settings).ok).toBe(false)
  })

  it('refuses a notice id named after an Object.prototype key', () => {
    const withNotices = readSettings({
      LEAD_CAPTURE_SOURCES: 'calculator',
      LEAD_CAPTURE_NOTICES: '{"v2":"Newsletter"}',
    })
    for (const notice of ['constructor', 'toString', 'hasOwnProperty']) {
      expect(readSubmission({ ...valid, notice }, withNotices)).toEqual({
        ok: false,
        reason: 'notice',
      })
    }
  })

  it('refuses NUL characters and lone surrogates, which Postgres cannot store', () => {
    expect(readSubmission({ ...valid, email: 'ja\u0000ne@example.com' }, settings)).toEqual({
      ok: false,
      reason: 'email',
    })
    for (const payload of [{ note: 'a\u0000b' }, { 'a\u0000b': 1 }, { list: [{ deep: '\u0000' }] }]) {
      expect(readSubmission({ ...valid, payload }, settings)).toEqual({
        ok: false,
        reason: 'payload',
      })
    }
    // Lone surrogates, which jsonb refuses too
    expect(readSubmission({ ...valid, payload: { note: 'a\uD800b' } }, settings).ok).toBe(false)
    expect(readSubmission({ ...valid, payload: { note: '\uDC00' } }, settings).ok).toBe(false)
    expect(readSubmission({ ...valid, email: 'ja\uD800ne@example.com' }, settings).ok).toBe(false)
    expect(readSubmission({ ...valid, payload: { note: '😀' } }, settings).ok).toBe(true)
    // The text of an escape is not a NUL
    expect(readSubmission({ ...valid, payload: { note: '\\u0000' } }, settings).ok).toBe(true)
  })

  it('refuses a body that is not a submission', () => {
    expect(readSubmission(null, settings)).toEqual({ ok: false, reason: 'email' })
    expect(readSubmission({ ...valid, email: 'not-an-email' }, settings).ok).toBe(false)
  })
})

describe('normalizeEmail', () => {
  it.each(['a@b', 'a b@c.d', '@c.d', `${'a'.repeat(250)}@b.co`, 12])('refuses %s', (value) => {
    expect(normalizeEmail(value)).toBeNull()
  })
})
