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
