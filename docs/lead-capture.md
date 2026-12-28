# Lead Capture

The `lead-capture` plugin (Tier C, `plugins/lead-capture`) collects emails on the public pages
of the app: waiting lists, calculators, downloads. It stores them in its own platform table,
gives each lead an unsubscribe link (RFC 8058 one-click included), takes the unsubscribes of your
email tool through a webhook, lists them in the admin area, and tells your app about each lead and
each unsubscribe. It sends no email itself.

The plugin stores nothing until `LEAD_CAPTURE_SOURCES` lists at least one source and `APP_URL`
gives the public URL of the API. Until then the public route accepts and drops every submission,
and the admin navigation does not change. With sources but no valid `APP_URL`, the API logs an
error at boot: `[lead-capture] Leads are not collected: set APP_URL…`.
To remove the plugin entirely, take it out of `packages/config/plugins.config.ts`.

## How it works

1. A public page posts the email, its source, the id of the notice shown next to the field and
   an optional small JSON payload to `POST /api/v1/apps/lead-capture/public/leads`.
2. The route always answers `202` with no body, so nobody can tell which emails are on the
   list. It drops, without saying so:
   - a filled honeypot field (`website`);
   - a source outside `LEAD_CAPTURE_SOURCES`;
   - an unknown notice id, when `LEAD_CAPTURE_NOTICES` is set;
   - a payload that is not a JSON object or is over 4 KB;
   - a NUL character in the email or the payload, which Postgres cannot store;
   - an address over its rate limit.
3. It keeps one row per email and source. The same email again updates `last_seen_at`, the
   notice and the payload (kept when none is sent). A person who unsubscribed stays
   unsubscribed, for every source, new ones included: anyone can post an email, so a
   submission never undoes an opt-out.
4. After answering, it dispatches the `lead-capture:lead.captured` event, and posts new leads to
   the webhook.

## Settings

Set them in the environment of the API (`apps/api/.env`). Leads belong to the app, not to a
workspace, so there is no per-workspace config. Each request reads them again.

| Variable | Default | Meaning |
|----------|---------|---------|
| `LEAD_CAPTURE_SOURCES` | none | Comma-separated sources a lead may come from, such as `calculator,waitlist`. Letters, digits, `.`, `_` and `-`, at most 64 characters each. Without it, nothing is stored |
| `LEAD_CAPTURE_RATE_LIMIT` | `10` | Submissions kept per client address (IPv6: per /64) and hour. Each API process counts its own; the core limit of public plugin routes (20 per minute) applies on top. Behind a reverse proxy that is not on the loopback, set `TRUST_PROXY`: otherwise every visitor has the proxy's address, they all share one count, and the leads past the limit are dropped without a word |
| `LEAD_CAPTURE_WEBHOOK_URL` | none | Receives each new lead, see [Webhook](#webhook) |
| `LEAD_CAPTURE_NOTICES` | none | JSON object of the notice texts by id, such as `{"newsletter-v1":"By giving your email you join our newsletter. One-click unsubscribe."}`. When set, a submission must name one of its ids. The admin page shows the text of each lead's notice |
| `LEAD_CAPTURE_RETENTION_DAYS` | `1095` (3 years) | Leads without contact for longer are flagged *to delete* in the admin page |
| `LEAD_CAPTURE_INBOUND_TOKEN` | none | Secret of the [inbound unsubscribe webhook](#inbound-unsubscribes-from-your-email-tool), at least 32 characters. Unset or shorter, the route answers `404`; shorter also logs `[lead-capture] The inbound unsubscribe webhook is off…` at boot. Generate it with `openssl rand -hex 32` |
| `APP_URL` | none, required | Public URL of the API, for the unsubscribe links. Not the address the API listens on, such as `0.0.0.0` in a container: without it, nothing is stored |

The unsubscribe links are signed with `APP_KEY`. Changing it invalidates the links already
sent.

## The form

```html
<form id="lead-form">
  <input type="email" name="email" required />
  <!-- Hidden from people, filled by bots -->
  <input type="text" name="website" tabindex="-1" autocomplete="off" hidden />
  <p>By giving your email you join our newsletter. One-click unsubscribe.</p>
  <button>Send</button>
</form>
```

```typescript
await fetch(`${API_URL}/api/v1/apps/lead-capture/public/leads`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    email: form.email.value,
    website: form.website.value,
    source: 'calculator',
    notice: 'newsletter-v1',
    payload: { hours: 3, materials: 12.5 },
  }),
})
```

The route needs no session and no CSRF token. Validate the email in the page: the answer is
`202` whatever was sent.

### Consent

The plugin stores the id of the notice shown and when (`notice_id`, `notice_shown_at`, updated
at each submission), so you can show what each person saw. Give each new wording a new id and
keep the old ids in `LEAD_CAPTURE_NOTICES`.

## Sending email: the event

The plugin sends no email. Listen to `lead-capture:lead.captured` in your app to send yours, for
example the result of a calculator:

```typescript
import type { LeadCapturedEvent } from '@plugins/lead-capture/contract'

export function register({ hooks }: ServerPluginContext): void {
  hooks.registerAction('lead-capture:lead.captured', async (event: LeadCapturedEvent) => {
    if (event.lead.source !== 'calculator') return
    await sendResultEmail(event.lead.email, event.lead.payload, event.unsubscribeUrl)
  })
}
```

```typescript
interface LeadCapturedEvent {
  lead: {
    id: string
    email: string // trimmed and lower-cased
    source: string
    notice: string
    noticeText: string | null
    payload: Record<string, unknown> | null
    createdAt: string // ISO 8601
    lastSeenAt: string
    unsubscribedAt: string | null // set when the person unsubscribed earlier, from any source
  }
  isNew: boolean // false when the email was already captured for this source
  unsubscribeUrl: string
}
```

- It is dispatched for every kept submission, new email or not, after the answer.
- It belongs to no workspace: every listener receives it, whatever the workspaces enabled, and
  gets no `tenantDb`.
- Put `unsubscribeUrl` in every marketing email you send to the lead, and send none when
  `lead.unsubscribedAt` is set. What the person asked for on the page, such as the result of a
  calculator, is up to you.

### One-click unsubscribe headers

Gmail and Yahoo require bulk senders to offer a one-click unsubscribe in the mail client
(RFC 8058). `unsubscribeUrl` takes those requests: set these two headers on each marketing email,
with the link of the lead between angle brackets:

```
List-Unsubscribe: <https://api.example.com/api/v1/apps/lead-capture/public/unsubscribe?token=…>
List-Unsubscribe-Post: List-Unsubscribe=One-Click
```

The mail must be DKIM-signed and the signature must cover both headers: most providers do it
when they add them. The `mail.send()` of the core (`core:service:mail:send`) cannot set headers
yet: send these emails through your provider's API or your email tool, or keep the link in the
body only.

## Unsubscribes: the event

Listen to `lead-capture:lead.unsubscribed` to forward each unsubscribe, for example to your
newsletter tool:

```typescript
import type { LeadUnsubscribedEvent } from '@plugins/lead-capture/contract'

export function register({ hooks }: ServerPluginContext): void {
  hooks.registerAction('lead-capture:lead.unsubscribed', async (event: LeadUnsubscribedEvent) => {
    await newsletter.unsubscribe(event.email)
  })
}
```

```typescript
interface LeadUnsubscribedEvent {
  email: string // trimmed and lower-cased
  sources: string[] // the sources of the leads it marked, sorted: every source of the email
  unsubscribedAt: string // ISO 8601
}
```

- It is dispatched once for each unsubscribe that marks rows, after the answer: confirming again,
  or a second one-click request, dispatches nothing. A lead stored from a new source while the
  person was unsubscribing can stay subscribed; unsubscribing it later dispatches again, for that
  source.
- Like `lead-capture:lead.captured`, it belongs to no workspace, and a failing listener is
  logged without changing the answer. It is not sent to the webhook.
- It is dispatched the same way when your email tool reports the unsubscribe, see
  [Inbound unsubscribes](#inbound-unsubscribes-from-your-email-tool).

## Webhook

When `LEAD_CAPTURE_WEBHOOK_URL` is set, each **new** lead is posted to it as JSON, with the
same body as the event, through the outbound HTTP service of the core (`app:http`): private
addresses are refused, and the request times out after 5 seconds. A failure is logged and not
retried. Point it at an automation tool (Zapier, Make, n8n…) to forward leads to an email tool
such as Brevo or Mailchimp.

## Inbound unsubscribes from your email tool

When the app syncs its leads to an email tool (Brevo, Mailchimp…), people also unsubscribe there,
from the tool's own campaign link. Point the tool's webhook at this route so they are unsubscribed
here too:

```
POST /api/v1/apps/lead-capture/public/inbound/unsubscribe
Authorization: Bearer <LEAD_CAPTURE_INBOUND_TOKEN>
Content-Type: application/json

{ "event": "unsubscribe", "email": "jane@example.com" }
```

- **Off by default.** Set `LEAD_CAPTURE_INBOUND_TOKEN` to a secret of at least 32 characters;
  until then the route answers `404`.
- **Token.** In an `Authorization: Bearer` header, or in the URL as `?token=…` for tools that only
  let you set a URL. Prefer the header: a URL ends up in the access logs of proxies. A wrong or
  missing token gets `401`.
- **Body.** A JSON object with a top-level `email`, the shape of Brevo's marketing webhooks (other
  fields are ignored), or `{ "emails": [...] }` with up to 100 emails.
- **Events.** When the body has an `event`, only these unsubscribe, compared case-insensitively:
  `unsubscribe`, `unsubscribed`, `spam`, `hard_bounce`, `hardBounce`, `complaint`. Any other event,
  such as `opened` or `soft_bounce`, gets `200` and changes nothing, so the tool may send every
  event to the same URL. Without `event`, the emails are unsubscribed.
- **Effect.** Each email is unsubscribed like with the link: every row of the email, whatever the
  source, and `lead-capture:lead.unsubscribed` is dispatched once per person who was still
  subscribed. An unknown email, or one already unsubscribed, changes nothing and dispatches
  nothing.
- **Answer.** `200` with `{ "processed": n }`, the number of people it unsubscribed. `400` for a
  malformed body: not a JSON object, an `event` that is not a string, neither or both of `email`
  and `emails`, more than 100 emails, or a value that is not an email.
- **No loop.** An app that blacklists the person in the tool on `lead-capture:lead.unsubscribed`
  may get the tool's webhook back. That second unsubscribe changes nothing and dispatches nothing,
  so the loop ends there.
- Like the other public routes, it needs no session and no CSRF token.

### Rate limit

The route has the core limit of public plugin routes: 20 requests per minute per sending address
(`LEAD_CAPTURE_RATE_LIMIT` does not apply). Past it, the tool gets `429` until the minute ends.
That is fine for the trickle of unsubscribes a list usually sees, but not for a burst: Brevo posts
one request per event, so a campaign that gets more than 20 unsubscribes in a minute from the
same Brevo address loses the rest unless Brevo retries them, and Brevo does not document a retry
policy for its marketing webhooks. If you expect bursts, send batches through `emails` (100 per
request, so 2,000 per minute) from an automation tool or a script that reads the tool's
unsubscribed contacts, as a reconciliation next to the webhook.

### Brevo

1. Generate the token (`openssl rand -hex 32`) and set it as `LEAD_CAPTURE_INBOUND_TOKEN`.
2. In Brevo, add a **marketing** webhook (not a transactional one) on the *Unsubscribed* event,
   and on *Marked as spam* and *Hard bounce* if you want those to unsubscribe too. We have not
   checked the current menu names: at the time of writing it is under the webhook settings of
   the account (*Settings → Webhooks*), but Brevo moves things; see its help on marketing
   webhooks.
3. As the URL, give
   `https://api.example.com/api/v1/apps/lead-capture/public/inbound/unsubscribe?token=<token>`.
   The `?token=` form works wherever Brevo takes a URL. If you create the webhook through
   Brevo's API, you can instead keep the URL plain and set a bearer token in the webhook's
   authentication; both are accepted here.

Brevo sends `"event": "unsubscribe"`, `"spam"` or `"hard_bounce"` with the contact's `email` at the
top level, which is what the route reads.

## Unsubscribe

Mail security scanners (Outlook Safe Links, Gmail, company gateways) open every link of an
email, so opening the link changes nothing:

- `GET /api/v1/apps/lead-capture/public/unsubscribe?token=…` shows a short page with an
  *Unsubscribe* button, or says the person is unsubscribed when they already are.
- The button posts a form to the same URL, which unsubscribes the person and shows the
  confirmation.
- A mail client's one-click request, a `POST` to the same URL with the form body
  `List-Unsubscribe=One-Click`, unsubscribes and gets `200` with no body. See
  [One-click unsubscribe headers](#one-click-unsubscribe-headers).

The `POST` needs no session and no CSRF token, like the lead form. The pages are in the language
of the `saas-locale` cookie or of the browser (English and French). An app can change their texts
through the `pluginTranslations` of its design, under `lead-capture`, like those of the admin
page (keys `unsubscribe.*`). A token that is invalid or was tampered with gets `400`, with an
error page except for one-click requests. Each page names its state in a `data-state`
attribute of its `<body>` (`confirm`, `done` or `invalid`), which no wording override changes. The token carries the lead id and an HMAC of it; it
does not expire.

Unsubscribing applies to the person, not to one source: it sets `unsubscribed_at` on every row
of the email and keeps them. A later submission from any source, a new one included, is stored
unsubscribed and its event carries `unsubscribedAt`. For later mailings, leave out the leads the
admin page and the CSV show as unsubscribed.

## Admin page

Administrators of the app (users with the `admin` role) find the leads at `/apps/lead-capture`,
linked from the admin navigation under *Marketing → Leads* once the plugin collects leads. The page
lists the leads, searches them by email or source, exports them as CSV (the search and the filter
apply), and deletes one, for example after an erasure request. A person who signed up from
several sources has one lead per source: delete each.

Each export and each deletion is recorded in the audit log as `plugin.custom`, with the
administrator as actor and no workspace:

- `leads.exported`: the number of leads, the filter, and whether a search applied, not its text;
- `lead.deleted`: the id of the lead, not its email.

### Retention

The plugin never deletes a lead by itself. A lead whose `last_seen_at` is older than
`LEAD_CAPTURE_RETENTION_DAYS` is flagged *to delete*: the page counts them and filters them, and
an administrator deletes them.

## Storage

One platform table, `plugin_lead-capture_leads`, created by the plugin's migrations:

| Column | |
|--------|-|
| `id` | UUID, carried by the unsubscribe token |
| `email`, `source` | Unique together |
| `notice_id`, `notice_shown_at` | The notice of the last submission, and when |
| `payload` | JSON object, at most 4 KB |
| `created_at`, `last_seen_at` | First and last submission |
| `unsubscribed_at` | Null while subscribed |

It has row level security that admits only the platform context of the plugin: workspace
requests, jobs and the system identity of the core cannot read it. Only the plugin's tenantless
routes and its admin routes reach it, through `platformDb`. The API is in
[API.md](./API.md#plugin-lead-capture).
