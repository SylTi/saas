import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { PluginPlatformDb } from '@saas/plugins-core'
import type { LeadFilter } from '../contract.js'
import type { LeadSubmission } from './submission.js'

const TABLE = '"plugin_lead-capture_leads"'
const BASE_COLUMNS = `id, email, source, notice_id, notice_shown_at, payload, created_at,
  last_seen_at, unsubscribed_at`
/** No contact for longer than the retention period: binds it, in days */
const STALE = 'last_seen_at < NOW() - make_interval(days => ?)'
const COLUMNS = `${BASE_COLUMNS}, ${STALE} AS to_delete`

export function toIso(value: Date): string
export function toIso(value: Date | null): string | null
export function toIso(value: Date | null): string | null {
  return value ? value.toISOString() : null
}

export interface LeadRow {
  id: string
  email: string
  source: string
  notice_id: string
  notice_shown_at: Date
  payload: Record<string, unknown> | null
  created_at: Date
  last_seen_at: Date
  unsubscribed_at: Date | null
  /** No contact for longer than the retention period */
  to_delete: boolean
}

/** A row an unsubscribe marked */
export interface UnsubscribedRow {
  email: string
  source: string
  unsubscribed_at: Date
}

export interface LeadQuery {
  search: string
  filter: LeadFilter
  retentionDays: number
}

export interface LeadPage {
  leads: LeadRow[]
  /** Leads that match the query */
  total: number
  /** Every lead flagged to delete, whatever the query */
  toDeleteCount: number
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`)
}

/** Condition and bindings of a query */
function matching({ search, filter, retentionDays }: LeadQuery): [string, Array<string | number>] {
  const clauses: string[] = []
  const bindings: Array<string | number> = []
  const term = search.trim()
  if (term) {
    clauses.push('(email ILIKE ? OR source ILIKE ?)')
    const pattern = `%${escapeLike(term)}%`
    bindings.push(pattern, pattern)
  }
  if (filter === 'toDelete') {
    clauses.push(STALE)
    bindings.push(retentionDays)
  }
  return [clauses.length > 0 ? clauses.join(' AND ') : 'TRUE', bindings]
}

export function createLeadStore(platformDb: PluginPlatformDb) {
  function transaction<T>(callback: (db: TransactionClientContract) => Promise<T>): Promise<T> {
    return platformDb.transaction((trx) => callback(trx as TransactionClientContract))
  }

  /** Set `unsubscribed_at` on the subscribed rows whose email is `emailSql` (one binding) */
  function markUnsubscribed(
    emailSql: string,
    binding: string | string[]
  ): Promise<UnsubscribedRow[]> {
    return transaction(async (db) => {
      const { rows } = await db.rawQuery<{ rows: UnsubscribedRow[] }>(
        `UPDATE ${TABLE} SET unsubscribed_at = NOW()
         WHERE email = ${emailSql} AND unsubscribed_at IS NULL
         RETURNING email, source, unsubscribed_at`,
        [binding]
      )
      return rows
    })
  }

  return {
    /**
     * Store a submission: a new row, or the existing row of the email and source with the new
     * notice, payload (kept when none is sent) and `last_seen_at`. An unsubscribed person stays
     * unsubscribed, a new source included: anyone can post an email, so a submission cannot
     * undo an opt-out.
     */
    capture(submission: LeadSubmission): Promise<{ lead: LeadRow; isNew: boolean }> {
      return transaction(async (db) => {
        const { rows } = await db.rawQuery<{ rows: Array<LeadRow & { inserted: boolean }> }>(
          `INSERT INTO ${TABLE} (email, source, notice_id, notice_shown_at, payload, unsubscribed_at)
           VALUES (?, ?, ?, NOW(), NULLIF(?, '')::jsonb,
             (SELECT MIN(unsubscribed_at) FROM ${TABLE} WHERE email = ?))
           ON CONFLICT (email, source) DO UPDATE SET
             notice_id = EXCLUDED.notice_id,
             notice_shown_at = EXCLUDED.notice_shown_at,
             payload = COALESCE(EXCLUDED.payload, ${TABLE}.payload),
             last_seen_at = NOW()
           RETURNING ${BASE_COLUMNS}, false AS to_delete, (xmax = 0) AS inserted`,
          [
            submission.email,
            submission.source,
            submission.notice,
            submission.payload === null ? '' : JSON.stringify(submission.payload),
            submission.email,
          ]
        )
        const { inserted, ...lead } = rows[0]
        return { lead, isNew: inserted }
      })
    },

    /**
     * False once the person of the lead unsubscribed, or when the lead was deleted: there is
     * nothing left to unsubscribe.
     */
    isSubscribed(id: string): Promise<boolean> {
      return transaction(async (db) => {
        const { rows } = await db.rawQuery<{ rows: Array<{ subscribed: boolean }> }>(
          `SELECT EXISTS (SELECT 1 FROM ${TABLE}
             WHERE email = (SELECT email FROM ${TABLE} WHERE id = ?) AND unsubscribed_at IS NULL
           ) AS subscribed`,
          [id]
        )
        return rows[0].subscribed
      })
    },

    /**
     * Unsubscribe the person of the lead: every row of the email, whatever the source. Returns
     * the rows it marked: none when the person had already unsubscribed or the lead was deleted
     * meanwhile. Concurrent calls mark each row once, so only one of them gets rows.
     */
    unsubscribe(id: string): Promise<UnsubscribedRow[]> {
      return markUnsubscribed(`(SELECT email FROM ${TABLE} WHERE id = ?)`, id)
    },

    /**
     * Unsubscribe these people, by email, as `unsubscribe` does for one lead. Returns the rows
     * it marked, by person: an email without a subscribed row gets none.
     */
    async unsubscribeEmails(emails: string[]): Promise<UnsubscribedRow[][]> {
      if (emails.length === 0) return []
      const byEmail = new Map<string, UnsubscribedRow[]>()
      for (const row of await markUnsubscribed('ANY(?::text[])', emails)) {
        const person = byEmail.get(row.email)
        if (person) person.push(row)
        else byEmail.set(row.email, [row])
      }
      return [...byEmail.values()]
    },

    page(query: LeadQuery, page: number, perPage: number): Promise<LeadPage> {
      const [condition, bindings] = matching(query)
      return transaction(async (db) => {
        const { rows: leads } = await db.rawQuery<{ rows: LeadRow[] }>(
          `SELECT ${COLUMNS} FROM ${TABLE} WHERE ${condition}
           ORDER BY last_seen_at DESC, id LIMIT ? OFFSET ?`,
          [query.retentionDays, ...bindings, perPage, (page - 1) * perPage]
        )
        // One scan for both counts
        const { rows: counts } = await db.rawQuery<{
          rows: Array<{ total: string; to_delete: string }>
        }>(
          `SELECT COUNT(*) FILTER (WHERE ${condition}) AS total,
             COUNT(*) FILTER (WHERE ${STALE}) AS to_delete
           FROM ${TABLE}`,
          [...bindings, query.retentionDays]
        )
        return {
          leads,
          total: Number(counts[0].total),
          toDeleteCount: Number(counts[0].to_delete),
        }
      })
    },

    /** Every lead that matches, for the CSV export */
    all(query: LeadQuery): Promise<LeadRow[]> {
      const [condition, bindings] = matching(query)
      return transaction(async (db) => {
        const { rows } = await db.rawQuery<{ rows: LeadRow[] }>(
          `SELECT ${COLUMNS} FROM ${TABLE} WHERE ${condition} ORDER BY last_seen_at DESC, id`,
          [query.retentionDays, ...bindings]
        )
        return rows
      })
    },

    /** False when the lead did not exist */
    remove(id: string): Promise<boolean> {
      return transaction(async (db) => {
        const { rowCount } = await db.rawQuery<{ rowCount: number }>(
          `DELETE FROM ${TABLE} WHERE id = ?`,
          [id]
        )
        return rowCount > 0
      })
    },
  }
}

export type LeadStore = ReturnType<typeof createLeadStore>
