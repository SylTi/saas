/**
 * Lead Capture Plugin - Contract
 *
 * What the app receives. Types only: import them from `@plugins/lead-capture/contract`.
 */

/** Action hook dispatched after each accepted submission, new email or not */
export const LEAD_CAPTURED_HOOK = 'lead-capture:lead.captured'

export interface CapturedLead {
  id: string
  /** Trimmed and lower-cased */
  email: string
  source: string
  /** Id of the notice shown next to the email field */
  notice: string
  /** Text of that notice, when the settings list it */
  noticeText: string | null
  payload: Record<string, unknown> | null
  /** ISO 8601 */
  createdAt: string
  /** ISO 8601 */
  lastSeenAt: string
  /** ISO 8601, null while subscribed. Submitting again does not subscribe again */
  unsubscribedAt: string | null
}

/** A lead in the admin API */
export interface AdminLead extends CapturedLead {
  /** ISO 8601: when the notice was shown, at the last submission */
  noticeShownAt: string
  /** No contact for longer than the retention period */
  toDelete: boolean
}

export type LeadFilter = 'all' | 'toDelete'

/** The argument of `lead-capture:lead.captured`, also the body sent to the webhook */
export interface LeadCapturedEvent {
  lead: CapturedLead
  /** False when the email had already been captured for this source */
  isNew: boolean
  /** The one-click unsubscribe link to put in every email sent to the lead */
  unsubscribeUrl: string
}
