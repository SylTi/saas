import { describe, expect, it } from 'vitest'
import {
  INBOUND_EMAILS_MAX,
  isInboundAuthorized,
  readInboundEmails,
} from '../src/server/inbound.js'

const TOKEN = 'a'.repeat(40)

describe('inbound unsubscribe webhook', () => {
  it('takes the token from a bearer header, else from the query', () => {
    expect(isInboundAuthorized(TOKEN, `Bearer ${TOKEN}`, undefined)).toBe(true)
    expect(isInboundAuthorized(TOKEN, `bearer ${TOKEN}`, undefined)).toBe(true)
    expect(isInboundAuthorized(TOKEN, undefined, TOKEN)).toBe(true)
    // A basic header is not ours: the query decides
    expect(isInboundAuthorized(TOKEN, 'Basic dXNlcjpwYXNz', TOKEN)).toBe(true)
    // The header wins over the query
    expect(isInboundAuthorized(TOKEN, 'Bearer wrong', TOKEN)).toBe(false)
    // Even a malformed one: it never falls back to the query
    expect(isInboundAuthorized(TOKEN, `Bearer wrong ${TOKEN}`, TOKEN)).toBe(false)
    expect(isInboundAuthorized(TOKEN, 'Bearer', TOKEN)).toBe(false)
  })

  it('refuses a missing, shorter, longer or different token', () => {
    expect(isInboundAuthorized(TOKEN, undefined, undefined)).toBe(false)
    expect(isInboundAuthorized(TOKEN, undefined, TOKEN.slice(1))).toBe(false)
    expect(isInboundAuthorized(TOKEN, undefined, `${TOKEN}a`)).toBe(false)
    expect(isInboundAuthorized(TOKEN, undefined, 'b'.repeat(40))).toBe(false)
    expect(isInboundAuthorized(TOKEN, undefined, [TOKEN])).toBe(false)
    expect(isInboundAuthorized(TOKEN, 'Bearer', undefined)).toBe(false)
  })

  it('reads the email of a Brevo marketing event, normalized', () => {
    const brevo = {
      id: 1,
      camp_id: 12,
      email: ' Jane@Example.com ',
      campaign_name: 'My First Campaign',
      event: 'unsubscribe',
      list_id: [3, 42],
      ts_event: 1604933737,
    }

    expect(readInboundEmails(brevo)).toEqual(['jane@example.com'])
  })

  it('acts on the events that mean "stop emailing", whatever their case', () => {
    for (const event of [
      'unsubscribe',
      'unsubscribed',
      'spam',
      'hard_bounce',
      'hardBounce',
      'complaint',
      'UNSUBSCRIBE',
    ]) {
      expect(readInboundEmails({ event, email: 'jane@example.com' }), event).toEqual([
        'jane@example.com',
      ])
    }
  })

  it('ignores the other events, whatever the rest of the body', () => {
    expect(readInboundEmails({ event: 'opened', email: 'jane@example.com' })).toEqual([])
    expect(readInboundEmails({ event: 'soft_bounce', email: 'jane@example.com' })).toEqual([])
    expect(readInboundEmails({ event: 'list_addition', contact_id: 3 })).toEqual([])
  })

  it('reads a batch of emails, without duplicates', () => {
    expect(
      readInboundEmails({ emails: ['a@example.com', 'B@example.com', 'b@example.com'] })
    ).toEqual(['a@example.com', 'b@example.com'])
    const max = Array.from({ length: INBOUND_EMAILS_MAX }, (_, index) => `p${index}@example.com`)
    expect(readInboundEmails({ emails: max })).toHaveLength(INBOUND_EMAILS_MAX)
  })

  it('refuses a malformed body', () => {
    const tooMany = Array.from(
      { length: INBOUND_EMAILS_MAX + 1 },
      (_, index) => `p${index}@example.com`
    )
    for (const body of [
      null,
      'jane@example.com',
      ['jane@example.com'],
      {},
      { email: 'jane@example.com', emails: ['john@example.com'] },
      { email: 'not an email' },
      { email: 'ja\u0000ne@example.com' },
      { email: 3 },
      { emails: [] },
      { emails: 'jane@example.com' },
      { emails: ['jane@example.com', 'nope'] },
      { emails: tooMany },
      { event: 3, email: 'jane@example.com' },
      { event: 'unsubscribe' },
    ]) {
      expect(readInboundEmails(body), JSON.stringify(body)).toBeNull()
    }
  })
})
