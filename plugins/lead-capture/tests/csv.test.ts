import { describe, expect, it } from 'vitest'
import { csvCell, leadsCsv } from '../src/server/csv.js'
import type { LeadRow } from '../src/server/leads.js'

describe('CSV export', () => {
  it('quotes and neutralizes formulas', () => {
    expect(csvCell('plain')).toBe('plain')
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`)
    expect(csvCell('+33')).toBe("'+33")
  })

  it('writes one line per lead', () => {
    const at = new Date('2026-01-02T03:04:05.000Z')
    const lead: LeadRow = {
      id: 'id',
      email: 'jane@example.com',
      source: 'calculator',
      notice_id: 'v1',
      notice_shown_at: at,
      payload: { hours: 3 },
      created_at: at,
      last_seen_at: at,
      unsubscribed_at: null,
      to_delete: true,
    }

    expect(leadsCsv([lead]).split('\r\n')).toEqual([
      'email,source,notice,notice_shown_at,created_at,last_seen_at,unsubscribed_at,to_delete,payload',
      'jane@example.com,calculator,v1,2026-01-02T03:04:05.000Z,2026-01-02T03:04:05.000Z,2026-01-02T03:04:05.000Z,,yes,"{""hours"":3}"',
      '',
    ])
  })
})
