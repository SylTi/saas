/**
 * Lead Capture Plugin - Server Entrypoint
 *
 * Collects emails from public pages (docs/lead-capture.md):
 * - POST /public/leads: always 202, one row per email and source
 * - /public/unsubscribe?token=: the unsubscribe link. GET shows a button and changes nothing,
 *   since mail scanners open every link; POST unsubscribes, RFC 8058 one-click included
 * - POST /public/inbound/unsubscribe: an email tool's webhook unsubscribes people by email, with
 *   the LEAD_CAPTURE_INBOUND_TOKEN secret
 * - /admin/leads: list, search, CSV export and delete, for the app administrators; exports
 *   and deletions are audited
 * - the `lead-capture:lead.captured` event and an optional webhook, and the
 *   `lead-capture:lead.unsubscribed` event
 */

import {
  registerPluginTranslations,
  type NavSection,
  type PluginHttpContext,
  type ServerPluginContext,
} from '@saas/plugins-core'
import { clientIpKey } from '@saas/plugins-core/network'
import { leadsCsv } from './server/csv.js'
import type { AdminLead, LeadFilter } from './contract.js'
import { INBOUND_EMAILS_MAX, isInboundAuthorized, readInboundEmails } from './server/inbound.js'
import {
  createLeadStore,
  toIso,
  type LeadQuery,
  type LeadRow,
  type UnsubscribedRow,
} from './server/leads.js'
import {
  capturedEvent,
  capturedLead,
  notifyCaptured,
  notifyUnsubscribed,
  unsubscribedEvent,
} from './server/notify.js'
import { createRateLimiter } from './server/rate_limit.js'
import {
  INBOUND_TOKEN_MIN_LENGTH,
  isEnabled,
  isInboundTokenTooShort,
  readSettings,
  type LeadCaptureSettings,
} from './server/settings.js'
import { readSubmission } from './server/submission.js'
import {
  UNSUBSCRIBE_PAGE_CSP,
  unsubscribePage,
  type UnsubscribeView,
} from './server/unsubscribe_page.js'
import {
  UUID_PATTERN,
  createUnsubscribeToken,
  verifyUnsubscribeToken,
} from './server/unsubscribe_token.js'
import { translations } from './translations.js'

export { LEAD_CAPTURED_HOOK, LEAD_UNSUBSCRIBED_HOOK } from './contract.js'
export type * from './contract.js'

const PER_PAGE = 50

/** What the handlers use of the host context */
interface LeadHttpContext {
  request: {
    body(): unknown
    qs(): Record<string, unknown>
    ip(): string
    header(name: string): string | undefined
  }
  response: {
    status(code: number): LeadHttpContext['response']
    header(name: string, value: string): LeadHttpContext['response']
    send(body: unknown): void
    ok(body: unknown): void
    noContent(): void
    notFound(body: unknown): void
    unauthorized(body: unknown): void
    badRequest(body: unknown): void
  }
  params: Record<string, string>
}

const http = (ctx: PluginHttpContext): LeadHttpContext => ctx as unknown as LeadHttpContext

/**
 * The leads link of the admin navigation, once the plugin collects leads: until then it stores
 * nothing and the admin area does not change.
 */
export function adminNavFilter(sections: NavSection[]): NavSection[] {
  if (!isEnabled(readSettings())) return sections
  return [
    ...sections,
    {
      id: 'lead-capture.admin',
      label: 'Marketing',
      labelKey: { namespace: 'lead-capture', key: 'nav.section' },
      order: 500,
      items: [
        {
          id: 'lead-capture.leads',
          label: 'Leads',
          labelKey: { namespace: 'lead-capture', key: 'nav.leads' },
          href: '/apps/lead-capture',
          icon: 'Mail',
          order: 100,
          requires: { capability: 'admin' },
        },
      ],
    },
  ]
}

/** The JSON of a lead in the admin API */
function adminLead(lead: LeadRow, settings: LeadCaptureSettings): AdminLead {
  return {
    ...capturedLead(lead, settings),
    noticeShownAt: toIso(lead.notice_shown_at),
    toDelete: lead.to_delete,
  }
}

/** The body a mail client posts for an RFC 8058 one-click unsubscribe */
function isOneClick(body: unknown): boolean {
  return (
    typeof body === 'object' &&
    body !== null &&
    (body as Record<string, unknown>)['List-Unsubscribe'] === 'One-Click'
  )
}

function sendUnsubscribePage(
  { request, response }: LeadHttpContext,
  status: number,
  view: UnsubscribeView
): void {
  response
    .status(status)
    .header('Content-Type', 'text/html; charset=utf-8')
    .header('Cache-Control', 'no-store')
    .header('Content-Security-Policy', UNSUBSCRIBE_PAGE_CSP)
    .send(
      unsubscribePage(view, {
        cookie: request.header('cookie'),
        acceptLanguage: request.header('accept-language'),
      })
    )
}

/**
 * Dispatch `lead-capture:lead.unsubscribed` after the answer, for the rows one unsubscribe
 * marked. Nothing when it marked none, as when the person had already unsubscribed: the event
 * is sent once.
 */
function announceUnsubscribe(rows: UnsubscribedRow[]): void {
  const event = unsubscribedEvent(rows)
  if (!event) return
  setImmediate(() => {
    notifyUnsubscribed(event).catch((error: unknown) =>
      console.error('[lead-capture] Notifying an unsubscribe failed:', error)
    )
  })
}

function readQuery(
  request: LeadHttpContext['request'],
  settings: LeadCaptureSettings
): { query: LeadQuery; page: number } {
  const qs = request.qs()
  const search = typeof qs.search === 'string' ? qs.search.slice(0, 200) : ''
  const filter: LeadFilter = qs.filter === 'toDelete' ? 'toDelete' : 'all'
  const page = Math.max(1, Math.min(Number.parseInt(String(qs.page ?? '1'), 10) || 1, 100_000))
  return { query: { search, filter, retentionDays: settings.retentionDays }, page }
}

export async function register(context: ServerPluginContext): Promise<void> {
  const { routes, hooks, platformDb } = context
  if (!platformDb) {
    throw new Error('The lead-capture plugin needs the "core:db:platform" capability')
  }
  hooks.registerAction('app:boot', () => {
    const settings = readSettings()
    if (settings.sources.length > 0 && !isEnabled(settings)) {
      console.error(
        '[lead-capture] Leads are not collected: set APP_URL, the public URL of the API, for the unsubscribe links'
      )
    }
    // Never the token itself
    if (isInboundTokenTooShort()) {
      console.error(
        `[lead-capture] The inbound unsubscribe webhook is off: LEAD_CAPTURE_INBOUND_TOKEN must have at least ${INBOUND_TOKEN_MIN_LENGTH} characters`
      )
    }
  })
  // The unsubscribe page is rendered by the API
  registerPluginTranslations('lead-capture', translations)

  const leads = createLeadStore(platformDb)
  const limiter = createRateLimiter()

  await routes.post(
    '/public/leads',
    async (ctx) => {
      const { request, response } = http(ctx)
      const settings = readSettings()
      if (isEnabled(settings)) {
        const result = readSubmission(request.body(), settings)
        if (result.ok && limiter.hit(clientIpKey(request.ip()), settings.rateLimitPerHour)) {
          const { lead, isNew } = await leads.capture(result.submission)
          const event = capturedEvent(lead, isNew, settings)
          setImmediate(() => {
            notifyCaptured(event, { http: context.http, webhookUrl: settings.webhookUrl }).catch(
              (error: unknown) => console.error('[lead-capture] Notifying a lead failed:', error)
            )
          })
        }
      }
      // The same answer whatever happened: nobody can tell which emails are on the list
      response.status(202).send('')
    },
    { public: true, tenantless: true }
  )

  // Opening the link changes nothing: mail scanners open every link of an email
  await routes.get(
    '/public/unsubscribe',
    async (ctx) => {
      const leadId = verifyUnsubscribeToken(http(ctx).request.qs().token)
      let view: UnsubscribeView = { state: 'invalid' }
      if (leadId) {
        view = (await leads.isSubscribed(leadId))
          ? { state: 'confirm', token: createUnsubscribeToken(leadId) }
          : { state: 'done' }
      }
      sendUnsubscribePage(http(ctx), leadId ? 200 : 400, view)
    },
    { public: true, tenantless: true }
  )

  // The button of the page, and the one-click POST of mail clients (RFC 8058)
  await routes.post(
    '/public/unsubscribe',
    async (ctx) => {
      const { request, response } = http(ctx)
      const leadId = verifyUnsubscribeToken(request.qs().token)
      if (leadId) announceUnsubscribe(await leads.unsubscribe(leadId))
      if (isOneClick(request.body())) {
        // The mail client only reads the status
        response.status(leadId ? 200 : 400).send('')
        return
      }
      sendUnsubscribePage(http(ctx), leadId ? 200 : 400, { state: leadId ? 'done' : 'invalid' })
    },
    { public: true, tenantless: true }
  )

  // An email tool tells which people unsubscribed there, so they are unsubscribed here too
  await routes.post(
    '/public/inbound/unsubscribe',
    async (ctx) => {
      const { request, response } = http(ctx)
      const { inboundToken } = readSettings()
      if (!inboundToken) {
        return response.notFound({ error: 'NotFound', message: 'Not found' })
      }
      if (!isInboundAuthorized(inboundToken, request.header('authorization'), request.qs().token)) {
        return response.unauthorized({ error: 'Unauthorized', message: 'Invalid token' })
      }
      const emails = readInboundEmails(request.body())
      if (!emails) {
        return response.badRequest({
          error: 'InvalidBody',
          message: `Send a JSON object with an "email", or "emails": up to ${INBOUND_EMAILS_MAX} emails`,
        })
      }
      // An unknown email, or a person already unsubscribed, changes nothing and tells nobody:
      // so a tool that echoes our event back ends the loop
      const unsubscribed = await leads.unsubscribeEmails(emails)
      for (const rows of unsubscribed) announceUnsubscribe(rows)
      response.ok({ processed: unsubscribed.length })
    },
    { public: true, tenantless: true }
  )

  await routes.get(
    '/admin/leads',
    async (ctx) => {
      const { request, response } = http(ctx)
      const settings = readSettings()
      const { query, page } = readQuery(request, settings)
      const result = await leads.page(query, page, PER_PAGE)
      response.ok({
        data: {
          leads: result.leads.map((lead) => adminLead(lead, settings)),
          total: result.total,
          toDeleteCount: result.toDeleteCount,
          page,
          perPage: PER_PAGE,
          retentionDays: settings.retentionDays,
        },
      })
    },
    { admin: true }
  )

  await routes.get(
    '/admin/leads/export',
    async (ctx) => {
      const { request, response } = http(ctx)
      const { query } = readQuery(request, readSettings())
      const rows = await leads.all(query)
      // Counts only: the search may be an email
      await context.audit.record(ctx, {
        action: 'leads.exported',
        resourceType: 'lead',
        metadata: { count: rows.length, filter: query.filter, searched: query.search.trim() !== '' },
      })
      const csv = leadsCsv(rows)
      response
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', 'attachment; filename="leads.csv"')
        .header('Cache-Control', 'no-store')
        .send(csv)
    },
    { admin: true }
  )

  await routes.delete(
    '/admin/leads/:id',
    async (ctx) => {
      const { params, response } = http(ctx)
      const id = String(params.id ?? '')
      if (!UUID_PATTERN.test(id) || !(await leads.remove(id))) {
        return response.notFound({ error: 'LeadNotFound', message: 'No such lead' })
      }
      // The id only: the email is gone, as the person asked
      await context.audit.record(ctx, { action: 'lead.deleted', resourceType: 'lead', resourceId: id })
      response.noContent()
    },
    { admin: true }
  )
}
