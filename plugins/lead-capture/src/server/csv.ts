import { toIso, type LeadRow } from './leads.js'

const HEADER = [
  'email',
  'source',
  'notice',
  'notice_shown_at',
  'created_at',
  'last_seen_at',
  'unsubscribed_at',
  'to_delete',
  'payload',
]

/**
 * One CSV cell. A value a spreadsheet would run as a formula (=, +, -, @, tab, carriage
 * return first) gets a leading quote.
 */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

export function leadsCsv(leads: LeadRow[]): string {
  const lines = leads.map((lead) =>
    [
      lead.email,
      lead.source,
      lead.notice_id,
      toIso(lead.notice_shown_at),
      toIso(lead.created_at),
      toIso(lead.last_seen_at),
      toIso(lead.unsubscribed_at) ?? '',
      lead.to_delete ? 'yes' : 'no',
      lead.payload === null ? '' : JSON.stringify(lead.payload),
    ]
      .map(csvCell)
      .join(',')
  )
  return [HEADER.join(','), ...lines].join('\r\n') + '\r\n'
}
