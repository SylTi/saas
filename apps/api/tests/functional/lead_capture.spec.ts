import { test } from '@japa/runner'
import request from 'supertest'
import type { HttpContext } from '@adonisjs/core/http'
import { hookRegistry, pluginRegistry, type PluginManifest } from '@saas/plugins-core'
import sinon from 'sinon'
import { auditEventEmitter } from '#services/audit_event_emitter'
import { AUDIT_EVENT_TYPES } from '#constants/audit_events'
import { isCsrfExemptRoute } from '#utils/csrf_exempt_routes'
import { truncateAllTables } from '../bootstrap.js'
import { mountPluginFixture } from './helpers/plugin_fixtures.js'
import {
  BASE_URL,
  adminDb,
  createUser,
  loginAndGetCookie,
} from './helpers/plugin_purchase_fixtures.js'

// The lead-capture plugin: public submissions, unsubscribe links, the inbound unsubscribe
// webhook, admin API, event and webhook. The pages are checked by their state, not their
// wording, which an app may override

const LEADS = '/api/v1/apps/lead-capture/public/leads'
const UNSUBSCRIBE = '/api/v1/apps/lead-capture/public/unsubscribe'
const INBOUND = '/api/v1/apps/lead-capture/public/inbound/unsubscribe'
const INBOUND_TOKEN = 'inbound-token-of-the-email-tool-0123456789'
const ADMIN = '/api/v1/apps/lead-capture/admin/leads'
const TABLE = 'plugin_lead-capture_leads'

// Receives the webhook and listens to the event
const RECEIVER = 'lead-capture-receiver'
const WEBHOOK_URL = `${BASE_URL}/api/v1/apps/${RECEIVER}/public/hook`
const webhookBodies: Array<Record<string, unknown>> = []
const events: Array<Record<string, any>> = []
const unsubscribes: Array<Record<string, any>> = []

const receiverManifest: PluginManifest = {
  pluginId: RECEIVER,
  packageName: `@plugins/${RECEIVER}`,
  version: '1.0.0',
  tier: 'B',
  requestedCapabilities: [{ capability: 'app:routes', reason: 'Test' }],
}

await mountPluginFixture(receiverManifest, async ({ routes, hooks }) => {
  await routes.post(
    '/public/hook',
    (ctx) => {
      const { request: req, response } = ctx as unknown as HttpContext
      webhookBodies.push(req.body())
      response.noContent()
    },
    { public: true, tenantless: true }
  )
  hooks.registerAction('lead-capture:lead.captured', (event: unknown) => {
    events.push(event as Record<string, any>)
  })
  hooks.registerAction('lead-capture:lead.unsubscribed', (event: unknown) => {
    unsubscribes.push(event as Record<string, any>)
  })
})

let ipCounter = 0
/** A client address of its own, so the rate limit of one test does not reach the others */
function newIp(): string {
  ipCounter += 1
  return `203.0.113.${ipCounter}`
}

function submit(body: Record<string, unknown>, ip: string = newIp()): request.Test {
  return request(BASE_URL).post(LEADS).set('X-Forwarded-For', ip).send(body)
}

const lead = (email: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  email,
  source: 'calculator',
  notice: 'v1',
  payload: { hours: 3 },
  ...extra,
})

/** What the email tool posts: the token in a bearer header, else in the query */
function inbound(
  body: unknown,
  auth: { bearer?: string; query?: string } = { bearer: INBOUND_TOKEN }
): request.Test {
  const call = request(BASE_URL)
    .post(INBOUND)
    .set('X-Forwarded-For', newIp())
    .query(auth.query === undefined ? {} : { token: auth.query })
  if (auth.bearer !== undefined) call.set('Authorization', `Bearer ${auth.bearer}`)
  return call.send(body as object)
}

async function rows(): Promise<Array<Record<string, any>>> {
  return adminDb().from(TABLE).orderBy('email')
}

/** Long enough for an event that should not come */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 200))
}

async function eventually(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

test.group('Lead capture', (group) => {
  group.setup(() => {
    const keys = [
      'LEAD_CAPTURE_SOURCES',
      'LEAD_CAPTURE_RATE_LIMIT',
      'LEAD_CAPTURE_WEBHOOK_URL',
      'LEAD_CAPTURE_NOTICES',
      'LEAD_CAPTURE_RETENTION_DAYS',
      'LEAD_CAPTURE_INBOUND_TOKEN',
      'APP_URL',
    ]
    const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
    process.env.LEAD_CAPTURE_SOURCES = 'calculator,waitlist'
    process.env.LEAD_CAPTURE_RATE_LIMIT = '5'
    process.env.LEAD_CAPTURE_WEBHOOK_URL = WEBHOOK_URL
    process.env.LEAD_CAPTURE_NOTICES = JSON.stringify({ v1: 'You join the newsletter' })
    process.env.APP_URL = BASE_URL
    process.env.LEAD_CAPTURE_INBOUND_TOKEN = INBOUND_TOKEN
    delete process.env.LEAD_CAPTURE_RETENTION_DAYS
    return () => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

  group.each.setup(async () => {
    await truncateAllTables()
    webhookBodies.length = 0
    events.length = 0
    unsubscribes.length = 0
  })

  group.teardown(() => {
    hookRegistry.removeAllPluginHooks(RECEIVER)
    pluginRegistry.unregister(RECEIVER)
  })

  test('the table is a platform table that passes the boot check', async ({ assert }) => {
    const { rows: checked } = await adminDb().rawQuery(
      `SELECT app.assert_platform_table('"${TABLE}"'::regclass, 'lead-capture') AS ok`
    )
    assert.lengthOf(checked, 1)
  })

  test('answers 202 with no body for a new and a repeated email, and keeps one row', async ({
    assert,
  }) => {
    const first = await submit(lead(' Jane@Example.com '))
    assert.equal(first.status, 202)
    assert.equal(first.text, '')

    const [created] = await rows()
    assert.containsSubset(created, {
      email: 'jane@example.com',
      source: 'calculator',
      notice_id: 'v1',
      payload: { hours: 3 },
      unsubscribed_at: null,
    })
    assert.instanceOf(created.notice_shown_at, Date)

    await adminDb()
      .from(TABLE)
      .update({ last_seen_at: new Date('2025-01-01T00:00:00Z') })

    const repeat = await submit(lead('jane@example.com', { payload: { hours: 5 } }))
    assert.equal(repeat.status, 202)
    assert.equal(repeat.text, '')

    const all = await rows()
    assert.lengthOf(all, 1)
    assert.equal(all[0].id, created.id)
    assert.deepEqual(all[0].payload, { hours: 5 })
    assert.isAbove(all[0].last_seen_at.getTime(), new Date('2025-06-01T00:00:00Z').getTime())

    // A submission without a payload keeps the last one
    await submit({ email: 'jane@example.com', source: 'calculator', notice: 'v1' }).expect(202)
    const [kept] = await rows()
    assert.deepEqual(kept.payload, { hours: 5 })
  })

  test('keeps one row per email and source', async ({ assert }) => {
    const ip = newIp()
    await submit(lead('jane@example.com'), ip).expect(202)
    await submit(lead('jane@example.com', { source: 'waitlist' }), ip).expect(202)

    const all = await rows()
    assert.deepEqual(all.map(({ source }) => source).sort(), ['calculator', 'waitlist'])
  })

  test('drops what the honeypot catches', async ({ assert }) => {
    const response = await submit(lead('bot@example.com', { website: 'https://spam.example' }))

    assert.equal(response.status, 202)
    assert.lengthOf(await rows(), 0)
  })

  test('drops submissions over the rate limit of an address', async ({ assert }) => {
    const ip = newIp()
    for (let index = 0; index < 6; index++) {
      await submit(lead(`person${index}@example.com`), ip).expect(202)
    }

    assert.lengthOf(await rows(), 5)
    await submit(lead('other@example.com')).expect(202)
    assert.lengthOf(await rows(), 6)
  })

  test('drops a payload over the cap, an unknown source and an unknown notice', async ({
    assert,
  }) => {
    const ip = newIp()
    await submit(lead('big@example.com', { payload: { text: 'x'.repeat(5000) } }), ip).expect(202)
    await submit(lead('other@example.com', { source: 'elsewhere' }), ip).expect(202)
    await submit(lead('notice@example.com', { notice: 'v9' }), ip).expect(202)

    assert.lengthOf(await rows(), 0)
  })

  test('drops NUL characters and lone surrogates, which Postgres cannot store', async ({
    assert,
  }) => {
    const ip = newIp()
    await submit(lead('ja\u0000ne@example.com'), ip).expect(202)
    await submit(lead('jane@example.com', { payload: { note: 'a\u0000b' } }), ip).expect(202)
    await submit(lead('jane@example.com', { payload: { 'a\u0000b': 1 } }), ip).expect(202)
    // A lone surrogate, which jsonb refuses too
    await submit(lead('jane@example.com', { payload: { note: 'a\uD800b' } }), ip).expect(202)

    assert.lengthOf(await rows(), 0)
  })

  test('stores nothing without APP_URL, which the unsubscribe links need', async ({ assert }) => {
    const appUrl = process.env.APP_URL
    delete process.env.APP_URL
    try {
      await submit(lead('jane@example.com')).expect(202)
    } finally {
      process.env.APP_URL = appUrl
    }

    assert.lengthOf(await rows(), 0)
  })

  test('stores nothing while no source is configured', async ({ assert }) => {
    const sources = process.env.LEAD_CAPTURE_SOURCES
    delete process.env.LEAD_CAPTURE_SOURCES
    try {
      await submit(lead('jane@example.com')).expect(202)
    } finally {
      process.env.LEAD_CAPTURE_SOURCES = sources
    }

    assert.lengthOf(await rows(), 0)
  })

  test('dispatches lead-capture:lead.captured each time and sends new leads to the webhook', async ({
    assert,
  }) => {
    const ip = newIp()
    await submit(lead('jane@example.com'), ip).expect(202)
    await eventually(() => events.length === 1 && webhookBodies.length === 1, 'the first lead')

    await submit(lead('jane@example.com'), ip).expect(202)
    await eventually(() => events.length === 2, 'the repeated lead')

    const [first, second] = events
    assert.isTrue(first.isNew)
    assert.isFalse(second.isNew)
    assert.containsSubset(first.lead, {
      email: 'jane@example.com',
      source: 'calculator',
      notice: 'v1',
      noticeText: 'You join the newsletter',
      payload: { hours: 3 },
    })
    assert.match(first.unsubscribeUrl, new RegExp(`^${BASE_URL}${UNSUBSCRIBE}\\?token=`))

    // Only new leads reach the webhook
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.lengthOf(webhookBodies, 1)
    assert.deepEqual(webhookBodies[0], first)
  })

  test('opening the unsubscribe link only shows a button that posts to it', async ({ assert }) => {
    await submit(lead('jane@example.com')).expect(202)
    await eventually(() => events.length === 1, 'the event')
    const link = new URL(events[0].unsubscribeUrl)

    // Mail scanners open every link: twice, to be sure
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await request(BASE_URL)
        .get(link.pathname + link.search)
        .set('Accept-Language', 'fr-FR,fr;q=0.9')
      assert.equal(response.status, 200)
      assert.match(response.headers['content-type'], /^text\/html/)
      assert.include(response.text, '<html lang="fr">')
      assert.include(response.text, 'data-state="confirm"')
      assert.include(response.text, `<form method="post" action="${link.search}">`)
      // The API's own policy forbids any form
      // The page's own policy replaces the global one: a second, appended header would show here
      assert.equal(
        response.headers['content-security-policy'],
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
      )
    }

    const [row] = await rows()
    assert.isNull(row.unsubscribed_at)
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.lengthOf(unsubscribes, 0)
  })

  test('the button unsubscribes once and dispatches lead-capture:lead.unsubscribed once', async ({
    assert,
  }) => {
    const ip = newIp()
    await submit(lead('jane@example.com'), ip).expect(202)
    await submit(lead('jane@example.com', { source: 'waitlist' }), ip).expect(202)
    await eventually(() => events.length === 2, 'the events')
    const link = new URL(events[0].unsubscribeUrl)

    // What the browser sends for the form: a form body with no field, and no CSRF token
    const response = await request(BASE_URL)
      .post(link.pathname + link.search)
      .type('form')
      .send('')
      .set('Accept-Language', 'fr-FR,fr;q=0.9')
    assert.equal(response.status, 200)
    assert.match(response.headers['content-type'], /^text\/html/)
    assert.include(response.text, '<html lang="fr">')
    assert.include(response.text, 'data-state="done"')
    assert.notInclude(response.text, '<form')

    const marked = await rows()
    for (const row of marked) assert.instanceOf(row.unsubscribed_at, Date)
    await eventually(() => unsubscribes.length === 1, 'the unsubscribe event')
    assert.deepEqual(unsubscribes[0], {
      email: 'jane@example.com',
      sources: ['calculator', 'waitlist'],
      unsubscribedAt: marked[0].unsubscribed_at.toISOString(),
    })

    // Posting again, or opening the link again, changes nothing and says it is done
    await request(BASE_URL)
      .post(link.pathname + link.search)
      .expect(200)
    const again = await request(BASE_URL)
      .get(link.pathname + link.search)
      .set('Accept-Language', 'en')
    assert.equal(again.status, 200)
    assert.include(again.text, 'data-state="done"')
    assert.notInclude(again.text, '<form')
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.lengthOf(unsubscribes, 1)
    assert.deepEqual(await rows(), marked)

    // Anyone can post an email: submitting again does not undo the opt-out
    await submit(lead('jane@example.com'), ip).expect(202)
    const [still] = await rows()
    assert.instanceOf(still.unsubscribed_at, Date)
    await eventually(() => events.length === 3, 'the third event')
    assert.isString(events[2].lead.unsubscribedAt)
    assert.isNull(events[0].lead.unsubscribedAt)
  })

  test('takes the RFC 8058 one-click POST of mail clients', async ({ assert }) => {
    await submit(lead('jane@example.com')).expect(202)
    await eventually(() => events.length === 1, 'the event')
    const link = new URL(events[0].unsubscribeUrl)

    const response = await request(BASE_URL)
      .post(link.pathname + link.search)
      .type('form')
      .send('List-Unsubscribe=One-Click')
    assert.equal(response.status, 200)
    assert.equal(response.text, '')

    const [row] = await rows()
    assert.instanceOf(row.unsubscribed_at, Date)
    await eventually(() => unsubscribes.length === 1, 'the unsubscribe event')

    // A repeat is still a success, and tells nobody
    await request(BASE_URL)
      .post(link.pathname + link.search)
      .type('form')
      .send('List-Unsubscribe=One-Click')
      .expect(200)
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.lengthOf(unsubscribes, 1)
  })

  test('the unsubscribe POST needs no CSRF token', async ({ assert }) => {
    // CSRF is off in tests: check the exemption the shield config reads
    assert.isTrue(isCsrfExemptRoute(UNSUBSCRIBE, 'POST'))
    assert.isTrue(isCsrfExemptRoute(LEADS, 'POST'))
    assert.isTrue(isCsrfExemptRoute(INBOUND, 'POST'))
  })

  test('unsubscribing applies to the person, across every source', async ({ assert }) => {
    const ip = newIp()
    await submit(lead('jane@example.com'), ip).expect(202)
    await submit(lead('jane@example.com', { source: 'waitlist' }), ip).expect(202)
    await submit(lead('john@example.com'), ip).expect(202)
    await eventually(() => events.length === 3, 'the events')
    const linkOf = (email: string): URL =>
      new URL(
        events.find((event) => event.lead.email === email && event.lead.source === 'calculator')!
          .unsubscribeUrl
      )

    for (const email of ['jane@example.com', 'john@example.com']) {
      const link = linkOf(email)
      await request(BASE_URL)
        .post(link.pathname + link.search)
        .expect(200)
    }
    const unsubscribed = await rows()
    assert.lengthOf(unsubscribed, 3)
    for (const row of unsubscribed) assert.instanceOf(row.unsubscribed_at, Date)

    // An existing row of another source, then a source the person never used
    await submit(lead('jane@example.com', { source: 'waitlist' }), ip).expect(202)
    await submit(lead('john@example.com', { source: 'waitlist' }), ip).expect(202)
    await eventually(() => events.length === 5, 'the later events')
    const [jane, john] = events.slice(3)
    assert.containsSubset(jane, { isNew: false, lead: { source: 'waitlist' } })
    assert.isString(jane.lead.unsubscribedAt)
    assert.containsSubset(john, { isNew: true, lead: { source: 'waitlist' } })
    assert.isString(john.lead.unsubscribedAt)
    const later = await rows()
    const johnWaitlist = later.find(
      (row) => row.email === 'john@example.com' && row.source === 'waitlist'
    )
    assert.instanceOf(johnWaitlist?.unsubscribed_at, Date)
  })

  test('a tampered or malformed token is refused and changes nothing', async ({ assert }) => {
    await submit(lead('jane@example.com')).expect(202)
    await eventually(() => events.length === 1, 'the event')
    const token = new URL(events[0].unsubscribeUrl).searchParams.get('token')!
    const [leadId, signature] = token.split('.')
    const flipped = signature.slice(0, -1) + (signature.endsWith('A') ? 'B' : 'A')

    for (const bad of [
      `${leadId}.${flipped}`,
      `00000000-0000-4000-8000-000000000000.${signature}`,
      leadId,
      '',
    ]) {
      for (const method of ['get', 'post'] as const) {
        const response = await request(BASE_URL)
          [method](UNSUBSCRIBE)
          .query({ token: bad })
          .set('Accept-Language', 'en')
        assert.equal(response.status, 400, `${method} ${bad}`)
        assert.include(response.text, 'data-state="invalid"')
        assert.notInclude(response.text, '<form')
      }
      const oneClick = await request(BASE_URL)
        .post(UNSUBSCRIBE)
        .query({ token: bad })
        .type('form')
        .send('List-Unsubscribe=One-Click')
      assert.equal(oneClick.status, 400, `one-click ${bad}`)
    }
    const [unchanged] = await rows()
    assert.isNull(unchanged.unsubscribed_at)
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.lengthOf(unsubscribes, 0)
  })

  test('the inbound webhook is off without a token of at least 32 characters', async ({
    assert,
  }) => {
    await submit(lead('jane@example.com')).expect(202)
    try {
      delete process.env.LEAD_CAPTURE_INBOUND_TOKEN
      await inbound({ email: 'jane@example.com' }).expect(404)
      process.env.LEAD_CAPTURE_INBOUND_TOKEN = INBOUND_TOKEN.slice(0, 31)
      await inbound({ email: 'jane@example.com' }, { bearer: INBOUND_TOKEN.slice(0, 31) }).expect(
        404
      )
    } finally {
      process.env.LEAD_CAPTURE_INBOUND_TOKEN = INBOUND_TOKEN
    }

    const [row] = await rows()
    assert.isNull(row.unsubscribed_at)
  })

  test('the inbound webhook refuses a wrong token, by header and by query', async ({ assert }) => {
    await submit(lead('jane@example.com')).expect(202)
    const body = { event: 'unsubscribe', email: 'jane@example.com' }

    for (const auth of [
      { bearer: 'wrong' },
      { bearer: `${INBOUND_TOKEN}x` },
      { query: 'wrong' },
      { query: INBOUND_TOKEN.slice(1) },
      {},
    ]) {
      const response = await inbound(body, auth)
      assert.equal(response.status, 401, JSON.stringify(auth))
    }

    const [row] = await rows()
    assert.isNull(row.unsubscribed_at)
    await settle()
    assert.lengthOf(unsubscribes, 0)
  })

  test('a Brevo unsubscribe marks every row of the person and dispatches once', async ({
    assert,
  }) => {
    const ip = newIp()
    await submit(lead('jane@example.com'), ip).expect(202)
    await submit(lead('jane@example.com', { source: 'waitlist' }), ip).expect(202)
    await submit(lead('john@example.com'), ip).expect(202)
    // What Brevo's marketing webhook posts, here with the token in the URL
    const brevo = {
      id: 1234,
      camp_id: 12,
      email: 'Jane@Example.com',
      campaign_name: 'My First Campaign',
      date_sent: '2026-12-01 10:00:00',
      date_event: '2026-12-02 09:30:00',
      event: 'unsubscribe',
      tag: '',
      list_id: [3, 42],
      ts_event: 1796203800,
    }

    const response = await inbound(brevo, { query: INBOUND_TOKEN }).expect(200)
    assert.deepEqual(response.body, { processed: 1 })

    const all = await rows()
    const jane = all.filter((row) => row.email === 'jane@example.com')
    assert.lengthOf(jane, 2)
    for (const row of jane) assert.instanceOf(row.unsubscribed_at, Date)
    assert.isNull(all.find((row) => row.email === 'john@example.com')!.unsubscribed_at)
    await eventually(() => unsubscribes.length === 1, 'the unsubscribe event')
    assert.deepEqual(unsubscribes[0], {
      email: 'jane@example.com',
      sources: ['calculator', 'waitlist'],
      unsubscribedAt: jane[0].unsubscribed_at.toISOString(),
    })

    // Marked as spam afterwards: nothing left to do
    const repeat = await inbound({ ...brevo, event: 'spam' }).expect(200)
    assert.deepEqual(repeat.body, { processed: 0 })
    await settle()
    assert.lengthOf(unsubscribes, 1)
    assert.deepEqual(await rows(), all)
  })

  test('the email tool echoing our unsubscribe back ends the loop', async ({ assert }) => {
    await submit(lead('jane@example.com')).expect(202)
    await eventually(() => events.length === 1, 'the event')
    const link = new URL(events[0].unsubscribeUrl)

    // The person unsubscribes by the link: the app blacklists them in the tool on the event...
    await request(BASE_URL)
      .post(link.pathname + link.search)
      .type('form')
      .send('List-Unsubscribe=One-Click')
      .expect(200)
    await eventually(() => unsubscribes.length === 1, 'the unsubscribe event')

    // ...and the tool's webhook tells us back: no change, so no event to forward again
    const echo = await inbound({ event: 'unsubscribed', email: unsubscribes[0].email }).expect(200)
    assert.deepEqual(echo.body, { processed: 0 })
    await settle()
    assert.lengthOf(unsubscribes, 1)
  })

  test('the inbound webhook ignores other events and unknown emails', async ({ assert }) => {
    await submit(lead('jane@example.com')).expect(202)

    for (const event of ['opened', 'delivered', 'soft_bounce', 'list_addition']) {
      const response = await inbound({ event, email: 'jane@example.com' }).expect(200)
      assert.deepEqual(response.body, { processed: 0 }, event)
    }
    const unknown = await inbound({ event: 'unsubscribe', email: 'nobody@example.com' }).expect(200)
    assert.deepEqual(unknown.body, { processed: 0 })

    const all = await rows()
    assert.lengthOf(all, 1)
    assert.isNull(all[0].unsubscribed_at)
    await settle()
    assert.lengthOf(unsubscribes, 0)
  })

  test('the inbound webhook takes a batch of emails, one event per person', async ({ assert }) => {
    const ip = newIp()
    await submit(lead('jane@example.com'), ip).expect(202)
    await submit(lead('jane@example.com', { source: 'waitlist' }), ip).expect(202)
    await submit(lead('john@example.com'), ip).expect(202)
    await submit(lead('kept@example.com'), ip).expect(202)

    const response = await inbound({
      emails: ['jane@example.com', 'JOHN@example.com', 'nobody@example.com', 'jane@example.com'],
    }).expect(200)
    assert.deepEqual(response.body, { processed: 2 })

    const all = await rows()
    for (const row of all) {
      if (row.email === 'kept@example.com') assert.isNull(row.unsubscribed_at)
      else assert.instanceOf(row.unsubscribed_at, Date, row.email)
    }
    await eventually(() => unsubscribes.length === 2, 'the unsubscribe events')
    assert.deepEqual(unsubscribes.map(({ email, sources }) => [email, sources]).sort(), [
      ['jane@example.com', ['calculator', 'waitlist']],
      ['john@example.com', ['calculator']],
    ])
  })

  test('the inbound webhook refuses a malformed body and changes nothing', async ({ assert }) => {
    await submit(lead('jane@example.com')).expect(202)
    const tooMany = Array.from({ length: 101 }, (_, index) => `p${index}@example.com`)

    for (const body of [
      {},
      { email: 'not an email' },
      { emails: [] },
      { emails: tooMany },
      { email: 'jane@example.com', emails: ['jane@example.com'] },
      { event: 3, email: 'jane@example.com' },
      ['jane@example.com'],
    ]) {
      const response = await inbound(body)
      assert.equal(response.status, 400, JSON.stringify(body).slice(0, 80))
    }
    const notJson = await request(BASE_URL)
      .post(INBOUND)
      .set('Authorization', `Bearer ${INBOUND_TOKEN}`)
      .set('Content-Type', 'application/json')
      .send('{"email": ')
    assert.equal(notJson.status, 400)

    const [row] = await rows()
    assert.isNull(row.unsubscribed_at)
    await settle()
    assert.lengthOf(unsubscribes, 0)
  })

  test('the admin API refuses visitors and users who are not administrators', async ({
    assert,
  }) => {
    await request(BASE_URL).get(ADMIN).expect(401)

    const user = await createUser()
    const cookies = await loginAndGetCookie(user.email)
    const listed = await request(BASE_URL).get(ADMIN).set('Cookie', cookies)
    assert.equal(listed.status, 403)
    const exported = await request(BASE_URL).get(`${ADMIN}/export`).set('Cookie', cookies)
    assert.equal(exported.status, 403)
    const deleted = await request(BASE_URL)
      .delete(`${ADMIN}/00000000-0000-4000-8000-000000000000`)
      .set('Cookie', cookies)
    assert.equal(deleted.status, 403)
  })

  test('an administrator lists, searches, exports and deletes leads, audited', async ({
    assert,
    cleanup,
  }) => {
    const ip = newIp()
    await submit(lead('jane@example.com'), ip).expect(202)
    await submit(lead('john@example.com', { source: 'waitlist' }), ip).expect(202)
    const admin = await createUser('admin')
    const cookies = await loginAndGetCookie(admin.email)
    const audit = sinon.spy(auditEventEmitter, 'emit')
    cleanup(() => audit.restore())
    const audited = (action: string) =>
      audit.args
        .map(([event]) => event)
        .filter(
          (event) => event.type === AUDIT_EVENT_TYPES.PLUGIN_CUSTOM && event.meta?.action === action
        )

    const listed = await request(BASE_URL).get(ADMIN).set('Cookie', cookies).expect(200)
    assert.equal(listed.body.data.total, 2)
    assert.equal(listed.body.data.retentionDays, 1095)
    assert.containsSubset(listed.body.data.leads, [
      { email: 'jane@example.com', noticeText: 'You join the newsletter', toDelete: false },
    ])

    const searched = await request(BASE_URL)
      .get(ADMIN)
      .query({ search: 'JOHN' })
      .set('Cookie', cookies)
      .expect(200)
    assert.deepEqual(
      searched.body.data.leads.map(({ email }: { email: string }) => email),
      ['john@example.com']
    )

    const exported = await request(BASE_URL)
      .get(`${ADMIN}/export`)
      .set('Cookie', cookies)
      .expect(200)
    assert.match(exported.headers['content-type'], /^text\/csv/)
    const lines = exported.text.trim().split('\r\n')
    assert.lengthOf(lines, 3)
    assert.isTrue(lines[0].startsWith('email,source,notice'))
    await request(BASE_URL)
      .get(`${ADMIN}/export`)
      .query({ search: 'john@example.com' })
      .set('Cookie', cookies)
      .expect(200)
    const exports = audited('leads.exported')
    assert.lengthOf(exports, 2)
    assert.containsSubset(exports, [
      {
        tenantId: null,
        actor: { type: 'user', id: admin.id },
        resource: { type: 'lead' },
        meta: { count: 2, filter: 'all', searched: false, pluginId: 'lead-capture' },
      },
      { meta: { count: 1, searched: true } },
    ])

    const jane = listed.body.data.leads.find(
      ({ email }: { email: string }) => email === 'jane@example.com'
    )
    await request(BASE_URL).delete(`${ADMIN}/${jane.id}`).set('Cookie', cookies).expect(204)
    await request(BASE_URL).delete(`${ADMIN}/${jane.id}`).set('Cookie', cookies).expect(404)
    const deletions = audited('lead.deleted')
    assert.lengthOf(deletions, 1)
    assert.containsSubset(deletions[0], {
      tenantId: null,
      actor: { type: 'user', id: admin.id },
      resource: { type: 'lead', id: jane.id },
    })
    // Counts and ids only, never an email
    assert.notInclude(JSON.stringify([...exports, ...deletions]), 'example.com')
    const remaining = await rows()
    assert.deepEqual(
      remaining.map(({ email }) => email),
      ['john@example.com']
    )
  })

  test('flags leads without contact past the retention period, and never deletes them', async ({
    assert,
  }) => {
    const ip = newIp()
    await submit(lead('old@example.com'), ip).expect(202)
    await submit(lead('recent@example.com'), ip).expect(202)
    const fourYearsAgo = new Date(Date.now() - 4 * 365 * 24 * 60 * 60 * 1000)
    await adminDb().from(TABLE).where('email', 'old@example.com').update({
      last_seen_at: fourYearsAgo,
    })
    const admin = await createUser('admin')
    const cookies = await loginAndGetCookie(admin.email)

    const all = await request(BASE_URL).get(ADMIN).set('Cookie', cookies).expect(200)
    assert.equal(all.body.data.toDeleteCount, 1)
    assert.deepEqual(
      all.body.data.leads.map(({ email, toDelete }: { email: string; toDelete: boolean }) => [
        email,
        toDelete,
      ]),
      [
        ['recent@example.com', false],
        ['old@example.com', true],
      ]
    )

    const flagged = await request(BASE_URL)
      .get(ADMIN)
      .query({ filter: 'toDelete' })
      .set('Cookie', cookies)
      .expect(200)
    assert.equal(flagged.body.data.total, 1)
    assert.equal(flagged.body.data.leads[0].email, 'old@example.com')

    // A shorter configured period flags more leads
    process.env.LEAD_CAPTURE_RETENTION_DAYS = '1'
    try {
      await adminDb()
        .from(TABLE)
        .where('email', 'recent@example.com')
        .update({
          last_seen_at: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
        })
      const shorter = await request(BASE_URL).get(ADMIN).set('Cookie', cookies).expect(200)
      assert.equal(shorter.body.data.toDeleteCount, 2)
    } finally {
      delete process.env.LEAD_CAPTURE_RETENTION_DAYS
    }

    assert.lengthOf(await rows(), 2)
  })
})
