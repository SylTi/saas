import { hookRegistry, type PluginHttpService } from '@saas/plugins-core'
import { LEAD_CAPTURED_HOOK, type CapturedLead, type LeadCapturedEvent } from '../contract.js'
import { toIso, type LeadRow } from './leads.js'
import { noticeText, type EnabledSettings, type LeadCaptureSettings } from './settings.js'
import { unsubscribeUrl } from './unsubscribe_token.js'

const WEBHOOK_TIMEOUT_MS = 5000

export function capturedLead(lead: LeadRow, settings: LeadCaptureSettings): CapturedLead {
  return {
    id: lead.id,
    email: lead.email,
    source: lead.source,
    notice: lead.notice_id,
    noticeText: noticeText(settings, lead.notice_id),
    payload: lead.payload,
    createdAt: toIso(lead.created_at),
    lastSeenAt: toIso(lead.last_seen_at),
    unsubscribedAt: toIso(lead.unsubscribed_at),
  }
}

export function capturedEvent(
  lead: LeadRow,
  isNew: boolean,
  settings: EnabledSettings
): LeadCapturedEvent {
  return {
    lead: capturedLead(lead, settings),
    isNew,
    unsubscribeUrl: unsubscribeUrl(settings.apiOrigin, lead.id),
  }
}

/**
 * Tell the app: the `lead-capture:lead.captured` listeners for every submission, the webhook
 * for new leads. Run after the answer, so its duration does not tell whether the email is new.
 */
export async function notifyCaptured(
  event: LeadCapturedEvent,
  deps: { http: PluginHttpService; webhookUrl: string | null }
): Promise<void> {
  // No tenant: the leads belong to the app, so every listener hears it
  await hookRegistry.dispatchActionForTenant(null, LEAD_CAPTURED_HOOK, event)

  if (!event.isNew || !deps.webhookUrl) return
  try {
    const response = await deps.http.request(deps.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
      timeoutMs: WEBHOOK_TIMEOUT_MS,
      maxResponseBytes: 1024,
    })
    if (!response.ok) {
      console.error(`[lead-capture] The webhook answered ${response.status}`)
    }
  } catch (error) {
    console.error(
      `[lead-capture] The webhook failed: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}
