import { test } from '@japa/runner'
import sinon from 'sinon'
import BrevoContacts from '#services/providers/mail/brevo_contacts'
import MailgunContacts from '#services/providers/mail/mailgun_contacts'
import ResendContacts from '#services/providers/mail/resend_contacts'
import SendGridContacts from '#services/providers/mail/sendgrid_contacts'
import SesContacts from '#services/providers/mail/ses_contacts'
import { signSesRequest } from '#services/providers/mail/ses_provider'

const EMAIL = 'lead@example.com'

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

function empty(status: number, headers: Record<string, string> = {}): Response {
  return new Response(null, { status, headers })
}

/** Replaces the network with the given answers, in order, and returns what the provider sent */
function stubFetch(sandbox: sinon.SinonSandbox, ...responses: Response[]) {
  const fetch = sandbox.stub(globalThis, 'fetch')
  responses.forEach((response, index) => fetch.onCall(index).resolves(response))
  return () =>
    fetch.getCalls().map(({ args: [url, init] }) => ({
      url: String(url),
      method: init?.method,
      headers: new Headers(init?.headers),
      body: init?.body,
      signal: init?.signal,
    }))
}

function formFields(body: unknown): Record<string, string> {
  return Object.fromEntries((body as FormData).entries()) as Record<string, string>
}

test.group('Mail contacts: Brevo', (group) => {
  const sandbox = sinon.createSandbox()
  const signal = new AbortController().signal
  const brevo = new BrevoContacts('xkeysib-key', 7)

  group.each.teardown(() => {
    sandbox.restore()
  })

  test('add creates or updates the contact on the list', async ({ assert }) => {
    const sent = stubFetch(sandbox, json({ id: 21 }, 201))

    assert.deepEqual(await brevo.add(EMAIL, signal), { success: true })

    const [request] = sent()
    assert.equal(request.url, 'https://api.brevo.com/v3/contacts')
    assert.equal(request.method, 'POST')
    assert.equal(request.headers.get('api-key'), 'xkeysib-key')
    assert.strictEqual(request.signal, signal)
    assert.deepEqual(JSON.parse(request.body as string), {
      email: EMAIL,
      listIds: [7],
      updateEnabled: true,
    })
  })

  test('an existing contact is updated (204)', async ({ assert }) => {
    stubFetch(sandbox, empty(204))

    assert.deepEqual(await brevo.add(EMAIL, signal), { success: true })
  })

  test('remove takes the address off the list', async ({ assert }) => {
    const sent = stubFetch(sandbox, json({ contacts: { success: [EMAIL], failure: [] } }, 201))

    assert.deepEqual(await brevo.remove(EMAIL, signal), { success: true })

    const [request] = sent()
    assert.equal(request.url, 'https://api.brevo.com/v3/contacts/lists/7/contacts/remove')
    assert.equal(request.method, 'POST')
    assert.deepEqual(JSON.parse(request.body as string), { emails: [EMAIL] })
  })

  test('unsubscribe blocklists the contact, creating it if needed', async ({ assert }) => {
    const sent = stubFetch(sandbox, empty(204))

    assert.deepEqual(await brevo.unsubscribe(EMAIL, signal), { success: true })

    const [request] = sent()
    assert.equal(request.url, 'https://api.brevo.com/v3/contacts')
    assert.deepEqual(JSON.parse(request.body as string), {
      email: EMAIL,
      emailBlacklisted: true,
      updateEnabled: true,
    })
  })

  test('a refusal is final, a 425, 429 or 5xx can be retried', async ({ assert }) => {
    stubFetch(
      sandbox,
      json({ code: 'invalid_parameter', message: 'List not found' }, 400),
      json({ code: 'account_in_process', message: 'Account under validation' }, 425),
      json({ message: 'Too many requests' }, 429),
      empty(502)
    )

    assert.deepEqual(await brevo.add(EMAIL, signal), {
      success: false,
      error: 'HTTP 400: List not found',
      retryable: false,
    })
    assert.deepEqual(await brevo.add(EMAIL, signal), {
      success: false,
      error: 'HTTP 425: Account under validation',
      retryable: true,
    })
    assert.deepEqual(await brevo.add(EMAIL, signal), {
      success: false,
      error: 'HTTP 429: Too many requests',
      retryable: true,
    })
    assert.deepEqual(await brevo.add(EMAIL, signal), {
      success: false,
      error: 'HTTP 502',
      retryable: true,
    })
  })
})

test.group('Mail contacts: Mailgun', (group) => {
  const sandbox = sinon.createSandbox()
  const signal = new AbortController().signal
  const mailgun = new MailgunContacts({
    apiKey: 'mg-key',
    listAddress: 'news@mg.example.com',
    region: 'eu',
  })
  const auth = `Basic ${Buffer.from('api:mg-key').toString('base64')}`

  group.each.teardown(() => {
    sandbox.restore()
  })

  test('add updates an existing member without touching its subscription', async ({ assert }) => {
    const sent = stubFetch(sandbox, json({ member: { address: EMAIL }, message: 'Updated' }))

    assert.deepEqual(await mailgun.add(EMAIL, signal), { success: true })

    const [request] = sent()
    assert.lengthOf(sent(), 1)
    assert.equal(
      request.url,
      'https://api.eu.mailgun.net/v3/lists/news%40mg.example.com/members/lead%40example.com'
    )
    assert.equal(request.method, 'PUT')
    assert.equal(request.headers.get('authorization'), auth)
    // No "subscribed": an unsubscribed member stays unsubscribed
    assert.deepEqual(formFields(request.body), { address: EMAIL })
  })

  test('add creates a member that is not on the list yet, without upsert', async ({ assert }) => {
    const sent = stubFetch(
      sandbox,
      json({ message: 'Member lead@example.com not found' }, 404),
      json({ member: { address: EMAIL }, message: 'Added' })
    )

    assert.deepEqual(await mailgun.add(EMAIL, signal), { success: true })

    const [update, creation] = sent()
    assert.lengthOf(sent(), 2)
    assert.equal(update.method, 'PUT')
    assert.equal(
      update.url,
      'https://api.eu.mailgun.net/v3/lists/news%40mg.example.com/members/lead%40example.com'
    )
    assert.equal(creation.url, 'https://api.eu.mailgun.net/v3/lists/news%40mg.example.com/members')
    assert.equal(creation.method, 'POST')
    assert.equal(creation.headers.get('authorization'), auth)
    assert.deepEqual(formFields(creation.body), { address: EMAIL })
  })

  test('remove deletes the member; an address that is not a member is done', async ({ assert }) => {
    const sent = stubFetch(
      sandbox,
      json({ member: { address: EMAIL } }),
      json({ message: 'Member not found' }, 404)
    )

    assert.deepEqual(await mailgun.remove(EMAIL, signal), { success: true })
    assert.deepEqual(await mailgun.remove(EMAIL, signal), { success: true })

    const [request] = sent()
    assert.equal(
      request.url,
      'https://api.eu.mailgun.net/v3/lists/news%40mg.example.com/members/lead%40example.com'
    )
    assert.equal(request.method, 'DELETE')
    assert.equal(request.headers.get('authorization'), auth)
  })

  test('unsubscribe upserts the member as not subscribed', async ({ assert }) => {
    const sent = stubFetch(sandbox, json({ member: { address: EMAIL } }))

    assert.deepEqual(await mailgun.unsubscribe(EMAIL, signal), { success: true })

    const [request] = sent()
    assert.equal(request.url, 'https://api.eu.mailgun.net/v3/lists/news%40mg.example.com/members')
    assert.deepEqual(formFields(request.body), {
      address: EMAIL,
      subscribed: 'false',
      upsert: 'true',
    })
  })

  test('the error message of the provider is kept', async ({ assert }) => {
    stubFetch(
      sandbox,
      json({ message: 'Mailing list news@mg.example.com not found' }, 404),
      json({ message: 'Mailing list news@mg.example.com not found' }, 404)
    )

    assert.deepEqual(await mailgun.add(EMAIL, signal), {
      success: false,
      error: 'HTTP 404: Mailing list news@mg.example.com not found',
      retryable: false,
    })
  })
})

test.group('Mail contacts: SendGrid', (group) => {
  const sandbox = sinon.createSandbox()
  const signal = new AbortController().signal
  const sendgrid = new SendGridContacts({
    apiKey: 'SG.key',
    listId: 'list-uuid',
    unsubscribeGroupId: 42,
  })

  group.each.teardown(() => {
    sandbox.restore()
  })

  test('add puts the contact on the list', async ({ assert }) => {
    const sent = stubFetch(sandbox, json({ job_id: 'job-1' }, 202))

    assert.deepEqual(await sendgrid.add(EMAIL, signal), { success: true })

    const [request] = sent()
    assert.equal(request.url, 'https://api.sendgrid.com/v3/marketing/contacts')
    assert.equal(request.method, 'PUT')
    assert.equal(request.headers.get('authorization'), 'Bearer SG.key')
    assert.deepEqual(JSON.parse(request.body as string), {
      list_ids: ['list-uuid'],
      contacts: [{ email: EMAIL }],
    })
  })

  test('remove looks the contact id up, then takes it off the list', async ({ assert }) => {
    const sent = stubFetch(
      sandbox,
      json({ result: { [EMAIL]: { contact: { id: 'contact-1', email: EMAIL } } } }),
      json({ job_id: 'job-2' }, 202)
    )

    assert.deepEqual(await sendgrid.remove(EMAIL, signal), { success: true })

    const [search, removal] = sent()
    assert.equal(search.url, 'https://api.sendgrid.com/v3/marketing/contacts/search/emails')
    assert.equal(search.method, 'POST')
    assert.deepEqual(JSON.parse(search.body as string), { emails: [EMAIL] })
    assert.equal(
      removal.url,
      'https://api.sendgrid.com/v3/marketing/lists/list-uuid/contacts?contact_ids=contact-1'
    )
    assert.equal(removal.method, 'DELETE')
  })

  test('remove of an unknown address is done without a second call', async ({ assert }) => {
    const sent = stubFetch(sandbox, json({ errors: [{ message: 'not found' }] }, 404))

    assert.deepEqual(await sendgrid.remove(EMAIL, signal), { success: true })
    assert.lengthOf(sent(), 1)
  })

  test('unsubscribe suppresses the address in the unsubscribe group', async ({ assert }) => {
    const sent = stubFetch(sandbox, json({ recipient_emails: [EMAIL] }, 201))

    assert.deepEqual(await sendgrid.unsubscribe(EMAIL, signal), { success: true })

    const [request] = sent()
    assert.equal(request.url, 'https://api.sendgrid.com/v3/asm/groups/42/suppressions')
    assert.equal(request.method, 'POST')
    assert.deepEqual(JSON.parse(request.body as string), { recipient_emails: [EMAIL] })
  })

  test('its error list is joined', async ({ assert }) => {
    stubFetch(sandbox, json({ errors: [{ field: null, message: 'too many requests' }] }, 429))

    assert.deepEqual(await sendgrid.add(EMAIL, signal), {
      success: false,
      error: 'HTTP 429: too many requests',
      retryable: true,
    })
  })
})

test.group('Mail contacts: Resend', (group) => {
  const sandbox = sinon.createSandbox()
  const signal = new AbortController().signal
  const resend = new ResendContacts('re_key', 'segment-1')
  const contact = 'https://api.resend.com/contacts/lead%40example.com'

  group.each.teardown(() => {
    sandbox.restore()
  })

  test('add puts an existing contact in the segment', async ({ assert }) => {
    const sent = stubFetch(sandbox, json({ id: 'segment-1' }))

    assert.deepEqual(await resend.add(EMAIL, signal), { success: true })

    const [membership] = sent()
    assert.equal(membership.url, `${contact}/segments/segment-1`)
    assert.equal(membership.method, 'POST')
    assert.equal(membership.headers.get('authorization'), 'Bearer re_key')
    assert.isUndefined(membership.body)
  })

  test('add creates an unknown contact in the segment', async ({ assert }) => {
    const sent = stubFetch(
      sandbox,
      json({ statusCode: 404, name: 'not_found', message: 'Contact not found' }, 404),
      json({ object: 'contact', id: 'contact-1' })
    )

    assert.deepEqual(await resend.add(EMAIL, signal), { success: true })

    const [, creation] = sent()
    assert.equal(creation.url, 'https://api.resend.com/contacts')
    assert.equal(creation.method, 'POST')
    assert.deepEqual(JSON.parse(creation.body as string), {
      email: EMAIL,
      segments: [{ id: 'segment-1' }],
    })
  })

  test('remove takes the contact out of the segment; an unknown one is done', async ({
    assert,
  }) => {
    const sent = stubFetch(
      sandbox,
      json({ object: 'contact_segment', id: 'contact-1', deleted: true }),
      json({ name: 'not_found', message: 'Contact not found' }, 404)
    )

    assert.deepEqual(await resend.remove(EMAIL, signal), { success: true })
    assert.deepEqual(await resend.remove(EMAIL, signal), { success: true })

    const [request] = sent()
    assert.equal(request.url, `${contact}/segments/segment-1`)
    assert.equal(request.method, 'DELETE')
  })

  test('unsubscribe sets the global status', async ({ assert }) => {
    const sent = stubFetch(sandbox, json({ object: 'contact', id: 'contact-1' }))

    assert.deepEqual(await resend.unsubscribe(EMAIL, signal), { success: true })

    const [request] = sent()
    assert.equal(request.url, contact)
    assert.equal(request.method, 'PATCH')
    assert.deepEqual(JSON.parse(request.body as string), { unsubscribed: true })
  })

  test('unsubscribe creates an unknown contact unsubscribed', async ({ assert }) => {
    const sent = stubFetch(
      sandbox,
      json({ name: 'not_found', message: 'Contact not found' }, 404),
      json({ object: 'contact', id: 'contact-1' })
    )

    assert.deepEqual(await resend.unsubscribe(EMAIL, signal), { success: true })

    const [, creation] = sent()
    assert.equal(creation.url, 'https://api.resend.com/contacts')
    assert.deepEqual(JSON.parse(creation.body as string), { email: EMAIL, unsubscribed: true })
  })

  test('a rate limit can be retried', async ({ assert }) => {
    stubFetch(sandbox, json({ name: 'rate_limit_exceeded', message: 'Too many requests' }, 429))

    assert.deepEqual(await resend.remove(EMAIL, signal), {
      success: false,
      error: 'HTTP 429: Too many requests',
      retryable: true,
    })
  })
})

test.group('Mail contacts: Amazon SES', (group) => {
  const sandbox = sinon.createSandbox()
  const signal = new AbortController().signal
  const settings = { region: 'eu-west-1', accessKeyId: 'AKID', secretAccessKey: 'secret' }
  const ses = new SesContacts(settings, 'Newsletter')
  const contacts =
    'https://email.eu-west-1.amazonaws.com/v2/email/contact-lists/Newsletter/contacts'

  group.each.teardown(() => {
    sandbox.restore()
  })

  /** Checks the signature against the method, the encoded path and the body that were sent */
  function assertSigned(
    assert: { equal: (actual: unknown, expected: unknown) => void },
    request: { url: string; method?: string; headers: Headers; body: unknown }
  ) {
    const amzDate = request.headers.get('x-amz-date')!
    const url = new URL(request.url)
    assert.equal(
      request.headers.get('authorization'),
      signSesRequest(settings, {
        method: request.method,
        host: url.host,
        path: url.pathname,
        body: (request.body as string | undefined) ?? '',
        contentType: 'application/json',
        now: new Date(
          amzDate.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z')
        ),
      }).authorization
    )
  }

  test('add creates the contact, signed', async ({ assert }) => {
    const sent = stubFetch(sandbox, empty(200))

    assert.deepEqual(await ses.add(EMAIL, signal), { success: true })

    const [request] = sent()
    assert.equal(request.url, contacts)
    assert.equal(request.method, 'POST')
    assert.deepEqual(JSON.parse(request.body as string), { EmailAddress: EMAIL })
    assertSigned(assert, request)
  })

  test('add of a contact already on the list is done', async ({ assert }) => {
    stubFetch(
      sandbox,
      json({ message: 'Contact already exists' }, 400, {
        'x-amzn-errortype': 'AlreadyExistsException:http://internal.amazon.com/',
      })
    )

    assert.deepEqual(await ses.add(EMAIL, signal), { success: true })
  })

  test('remove deletes the contact; one that is not on the list is done', async ({ assert }) => {
    const sent = stubFetch(
      sandbox,
      empty(200),
      json({ message: 'Contact does not exist' }, 404, { 'x-amzn-errortype': 'NotFoundException' })
    )

    assert.deepEqual(await ses.remove(EMAIL, signal), { success: true })
    assert.deepEqual(await ses.remove(EMAIL, signal), { success: true })

    const [request] = sent()
    assert.equal(request.url, `${contacts}/lead%40example.com`)
    assert.equal(request.method, 'DELETE')
    assert.isUndefined(request.body)
    assertSigned(assert, request)
  })

  test('the signature encodes the path segments a second time', ({ assert }) => {
    const sign = (path: string) =>
      signSesRequest(settings, {
        method: 'DELETE',
        host: 'email.eu-west-1.amazonaws.com',
        path,
        body: '',
        contentType: 'application/json',
        now: new Date('2026-12-28T10:00:00Z'),
      }).authorization

    // Signing the path once encoded as if it were not encoded gives another signature
    assert.notEqual(
      sign('/v2/email/contact-lists/L/contacts/lead%40example.com'),
      sign('/v2/email/contact-lists/L/contacts/lead@example.com')
    )
  })

  test('unsubscribe sets UnsubscribeAll, adding an unknown contact unsubscribed', async ({
    assert,
  }) => {
    const sent = stubFetch(
      sandbox,
      empty(200),
      json({ message: 'Contact does not exist' }, 404, { 'x-amzn-errortype': 'NotFoundException' }),
      empty(200)
    )

    assert.deepEqual(await ses.unsubscribe(EMAIL, signal), { success: true })
    assert.deepEqual(await ses.unsubscribe(EMAIL, signal), { success: true })

    const [update, , missing] = sent()
    assert.equal(update.url, `${contacts}/lead%40example.com`)
    assert.equal(update.method, 'PUT')
    assert.deepEqual(JSON.parse(update.body as string), { UnsubscribeAll: true })
    assertSigned(assert, update)
    assert.equal(missing.url, contacts)
    assert.equal(missing.method, 'POST')
    assert.deepEqual(JSON.parse(missing.body as string), {
      EmailAddress: EMAIL,
      UnsubscribeAll: true,
    })
  })

  test('a throttled call can be retried', async ({ assert }) => {
    stubFetch(sandbox, empty(429, { 'x-amzn-errortype': 'TooManyRequestsException' }))

    assert.deepEqual(await ses.add(EMAIL, signal), {
      success: false,
      error: 'HTTP 429',
      retryable: true,
    })
  })
})
