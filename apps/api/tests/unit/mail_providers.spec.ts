import { test } from '@japa/runner'
import sinon from 'sinon'
import nodemailer from 'nodemailer'
import type { MailMessage } from '#services/types/mail_provider'
import ResendProvider from '#services/providers/mail/resend_provider'
import BrevoProvider from '#services/providers/mail/brevo_provider'
import MailgunProvider from '#services/providers/mail/mailgun_provider'
import PostmarkProvider from '#services/providers/mail/postmark_provider'
import SendGridProvider from '#services/providers/mail/sendgrid_provider'
import SesProvider, { signSesRequest } from '#services/providers/mail/ses_provider'
import SmtpProvider from '#services/providers/mail/smtp_provider'
import { formatAddress } from '#services/providers/mail/mail_http'

const message: MailMessage = {
  from: { email: 'noreply@example.com', name: 'Acme, Inc' },
  to: ['ann@example.com', 'bob@example.com'],
  subject: 'Hello',
  html: '<p>Hello</p>',
  text: 'Hello',
  replyTo: 'support@example.com',
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

/** Replaces the network, and returns what the provider sent */
function stubFetch(sandbox: sinon.SinonSandbox, response: Response) {
  const fetch = sandbox.stub(globalThis, 'fetch').resolves(response)
  return () => {
    const [url, init] = fetch.firstCall.args
    return {
      url: String(url),
      method: init?.method,
      headers: new Headers(init?.headers),
      body: init?.body,
      signal: init?.signal,
    }
  }
}

test.group('Mail providers', (group) => {
  const sandbox = sinon.createSandbox()
  const signal = new AbortController().signal

  group.each.teardown(() => {
    sandbox.restore()
  })

  test('the sender name is quoted so its commas are not read as more addresses', ({ assert }) => {
    assert.equal(formatAddress(message.from), '"Acme, Inc" <noreply@example.com>')
    assert.equal(
      formatAddress({ email: 'a@example.com', name: 'Say "hi"' }),
      '"Say \\"hi\\"" <a@example.com>'
    )
    assert.equal(formatAddress({ email: 'a@example.com' }), 'a@example.com')
  })

  test('resend: sends with a bearer key and returns the email id', async ({ assert }) => {
    const sent = stubFetch(sandbox, json({ id: 'resend-1' }))

    const result = await new ResendProvider('re_key').send(message, signal)

    assert.deepEqual(result, { success: true, id: 'resend-1' })
    const request = sent()
    assert.equal(request.url, 'https://api.resend.com/emails')
    assert.equal(request.method, 'POST')
    assert.equal(request.headers.get('authorization'), 'Bearer re_key')
    assert.strictEqual(request.signal, signal)
    assert.containSubset(JSON.parse(request.body as string), {
      from: '"Acme, Inc" <noreply@example.com>',
      to: message.to,
      subject: 'Hello',
      html: '<p>Hello</p>',
      text: 'Hello',
      reply_to: 'support@example.com',
    })
  })

  test('resend: a refused mail returns the error message', async ({ assert }) => {
    stubFetch(
      sandbox,
      json({ statusCode: 422, name: 'validation_error', message: 'Invalid `to` field.' }, 422)
    )

    const result = await new ResendProvider('re_key').send(message, signal)

    assert.deepEqual(result, { success: false, error: 'Invalid `to` field.' })
  })

  test('brevo: sends with the api-key header and returns the message id', async ({ assert }) => {
    const sent = stubFetch(sandbox, json({ messageId: '<brevo-1@smtp-relay>' }, 201))

    const result = await new BrevoProvider('xkeysib-key').send(message, signal)

    assert.deepEqual(result, { success: true, id: '<brevo-1@smtp-relay>' })
    const request = sent()
    assert.equal(request.url, 'https://api.brevo.com/v3/smtp/email')
    assert.equal(request.method, 'POST')
    assert.equal(request.headers.get('api-key'), 'xkeysib-key')
    assert.equal(request.headers.get('content-type'), 'application/json')
    assert.strictEqual(request.signal, signal)
    assert.deepEqual(JSON.parse(request.body as string), {
      sender: { email: 'noreply@example.com', name: 'Acme, Inc' },
      to: [{ email: 'ann@example.com' }, { email: 'bob@example.com' }],
      subject: 'Hello',
      htmlContent: '<p>Hello</p>',
      textContent: 'Hello',
      replyTo: { email: 'support@example.com' },
    })
  })

  test('brevo: a refused mail returns the status and message', async ({ assert }) => {
    stubFetch(sandbox, json({ code: 'unauthorized', message: 'Key not found' }, 401))

    const result = await new BrevoProvider('xkeysib-key').send(message, signal)

    assert.deepEqual(result, { success: false, error: 'HTTP 401: Key not found' })
  })

  test('mailgun: posts a form with basic auth to the region of the domain', async ({ assert }) => {
    const sent = stubFetch(sandbox, json({ id: '<mailgun-1@mg.example.com>', message: 'Queued' }))
    const provider = new MailgunProvider({
      apiKey: 'key-1',
      domain: 'mg.example.com',
      region: 'eu',
    })

    const result = await provider.send(message, signal)

    assert.deepEqual(result, { success: true, id: '<mailgun-1@mg.example.com>' })
    const request = sent()
    assert.equal(request.url, 'https://api.eu.mailgun.net/v3/mg.example.com/messages')
    assert.equal(request.method, 'POST')
    assert.equal(
      request.headers.get('authorization'),
      `Basic ${Buffer.from('api:key-1').toString('base64')}`
    )
    assert.strictEqual(request.signal, signal)
    const form = request.body as FormData
    assert.equal(form.get('from'), '"Acme, Inc" <noreply@example.com>')
    assert.deepEqual(form.getAll('to'), message.to)
    assert.equal(form.get('subject'), 'Hello')
    assert.equal(form.get('html'), '<p>Hello</p>')
    assert.equal(form.get('text'), 'Hello')
    assert.equal(form.get('h:Reply-To'), 'support@example.com')
  })

  test('mailgun: the US host serves US domains', async ({ assert }) => {
    const sent = stubFetch(sandbox, json({ id: 'mailgun-2' }))
    const provider = new MailgunProvider({
      apiKey: 'key-1',
      domain: 'mg.example.com',
      region: 'us',
    })

    await provider.send({ ...message, text: undefined, replyTo: undefined }, signal)

    const request = sent()
    assert.equal(request.url, 'https://api.mailgun.net/v3/mg.example.com/messages')
    const form = request.body as FormData
    assert.isFalse(form.has('text'))
    assert.isFalse(form.has('h:Reply-To'))
  })

  test('mailgun: a refused mail returns the status and message, even in plain text', async ({
    assert,
  }) => {
    const provider = new MailgunProvider({
      apiKey: 'key-1',
      domain: 'mg.example.com',
      region: 'us',
    })

    stubFetch(sandbox, json({ message: "'from' parameter is missing" }, 400))
    assert.deepEqual(await provider.send(message, signal), {
      success: false,
      error: "HTTP 400: 'from' parameter is missing",
    })

    sandbox.restore()
    stubFetch(sandbox, new Response('Forbidden', { status: 401 }))
    assert.deepEqual(await provider.send(message, signal), {
      success: false,
      error: 'HTTP 401: Forbidden',
    })
  })

  test('postmark: sends with the server token to the configured stream', async ({ assert }) => {
    const sent = stubFetch(
      sandbox,
      json({ To: 'ann@example.com', MessageID: 'postmark-1', ErrorCode: 0, Message: 'OK' })
    )
    const provider = new PostmarkProvider({ serverToken: 'pm-token', messageStream: 'outbound' })

    const result = await provider.send(message, signal)

    assert.deepEqual(result, { success: true, id: 'postmark-1' })
    const request = sent()
    assert.equal(request.url, 'https://api.postmarkapp.com/email')
    assert.equal(request.method, 'POST')
    assert.equal(request.headers.get('x-postmark-server-token'), 'pm-token')
    assert.equal(request.headers.get('accept'), 'application/json')
    assert.strictEqual(request.signal, signal)
    assert.deepEqual(JSON.parse(request.body as string), {
      From: '"Acme, Inc" <noreply@example.com>',
      To: 'ann@example.com, bob@example.com',
      Subject: 'Hello',
      HtmlBody: '<p>Hello</p>',
      TextBody: 'Hello',
      ReplyTo: 'support@example.com',
      MessageStream: 'outbound',
    })
  })

  test('postmark: a refused mail returns the status and message', async ({ assert }) => {
    stubFetch(sandbox, json({ ErrorCode: 300, Message: 'Invalid email request' }, 422))
    const provider = new PostmarkProvider({ serverToken: 'pm-token', messageStream: 'outbound' })

    const result = await provider.send(message, signal)

    assert.deepEqual(result, { success: false, error: 'HTTP 422: Invalid email request' })
  })

  test('sendgrid: sends with a bearer key, text before html, id from the header', async ({
    assert,
  }) => {
    const sent = stubFetch(
      sandbox,
      new Response(null, { status: 202, headers: { 'x-message-id': 'sendgrid-1' } })
    )

    const result = await new SendGridProvider('SG.key').send(message, signal)

    assert.deepEqual(result, { success: true, id: 'sendgrid-1' })
    const request = sent()
    assert.equal(request.url, 'https://api.sendgrid.com/v3/mail/send')
    assert.equal(request.method, 'POST')
    assert.equal(request.headers.get('authorization'), 'Bearer SG.key')
    assert.strictEqual(request.signal, signal)
    assert.deepEqual(JSON.parse(request.body as string), {
      personalizations: [{ to: [{ email: 'ann@example.com' }, { email: 'bob@example.com' }] }],
      from: { email: 'noreply@example.com', name: 'Acme, Inc' },
      reply_to: { email: 'support@example.com' },
      subject: 'Hello',
      content: [
        { type: 'text/plain', value: 'Hello' },
        { type: 'text/html', value: '<p>Hello</p>' },
      ],
    })
  })

  test('sendgrid: a refused mail returns the status and every error message', async ({
    assert,
  }) => {
    stubFetch(
      sandbox,
      json({ errors: [{ message: 'Bad from', field: 'from' }, { message: 'Bad subject' }] }, 400)
    )

    const result = await new SendGridProvider('SG.key').send(message, signal)

    assert.deepEqual(result, { success: false, error: 'HTTP 400: Bad from; Bad subject' })
  })

  test('ses: signs requests like the AWS SDK signer', ({ assert }) => {
    // Expected value computed with @smithy/signature-v4, the signer of the AWS SDK
    const headers = signSesRequest(
      {
        region: 'eu-west-1',
        accessKeyId: 'AKIDEXAMPLE',
        secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
      },
      {
        host: 'email.eu-west-1.amazonaws.com',
        path: '/v2/email/outbound-emails',
        body: '{"hello":"wörld"}',
        contentType: 'application/json',
        now: new Date('2026-12-26T10:20:30.456Z'),
      }
    )

    assert.deepEqual(headers, {
      'x-amz-date': '20261226T102030Z',
      'authorization':
        'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261226/eu-west-1/ses/aws4_request, ' +
        'SignedHeaders=content-type;host;x-amz-date, ' +
        'Signature=d336f50b0810e627ac68448e460f0750519ba79c50d6cbda6d2bf33976d69a94',
    })
  })

  test('ses: sends a signed SendEmail request to the region and returns the id', async ({
    assert,
  }) => {
    const sent = stubFetch(sandbox, json({ MessageId: 'ses-1' }))
    const settings = { region: 'eu-west-1', accessKeyId: 'AKID', secretAccessKey: 'secret' }

    const result = await new SesProvider(settings).send(
      { ...message, from: { email: 'noreply@example.com', name: 'Équipe' } },
      signal
    )

    assert.deepEqual(result, { success: true, id: 'ses-1' })
    const request = sent()
    assert.equal(request.url, 'https://email.eu-west-1.amazonaws.com/v2/email/outbound-emails')
    assert.equal(request.method, 'POST')
    assert.strictEqual(request.signal, signal)
    const amzDate = request.headers.get('x-amz-date')!
    assert.match(amzDate, /^\d{8}T\d{6}Z$/)
    assert.equal(
      request.headers.get('authorization'),
      signSesRequest(settings, {
        host: 'email.eu-west-1.amazonaws.com',
        path: '/v2/email/outbound-emails',
        body: request.body as string,
        contentType: 'application/json',
        now: new Date(
          amzDate.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z')
        ),
      }).authorization
    )
    assert.deepEqual(JSON.parse(request.body as string), {
      FromEmailAddress: `=?UTF-8?B?${Buffer.from('Équipe').toString('base64')}?= <noreply@example.com>`,
      Destination: { ToAddresses: message.to },
      ReplyToAddresses: ['support@example.com'],
      Content: {
        Simple: {
          Subject: { Data: 'Hello', Charset: 'UTF-8' },
          Body: {
            Html: { Data: '<p>Hello</p>', Charset: 'UTF-8' },
            Text: { Data: 'Hello', Charset: 'UTF-8' },
          },
        },
      },
    })
  })

  test('ses: a refused mail returns the message, or the error type without one', async ({
    assert,
  }) => {
    const provider = new SesProvider({
      region: 'us-east-1',
      accessKeyId: 'AKID',
      secretAccessKey: 's',
    })

    stubFetch(
      sandbox,
      json({ message: 'Email address is not verified.' }, 400, {
        'x-amzn-errortype': 'MessageRejected:http://internal.amazon.com/coral/com.amazonaws.ses/',
      })
    )
    assert.deepEqual(await provider.send(message, signal), {
      success: false,
      error: 'HTTP 400: Email address is not verified.',
    })

    sandbox.restore()
    stubFetch(
      sandbox,
      json({}, 403, { 'x-amzn-errortype': 'UnrecognizedClientException:http://internal' })
    )
    assert.deepEqual(await provider.send(message, signal), {
      success: false,
      error: 'HTTP 403: UnrecognizedClientException',
    })
  })

  test('smtp: connects with the settings and sends the mail', async ({ assert }) => {
    const sendMail = sandbox.stub().resolves({ messageId: '<smtp-1@example.com>' })
    const createTransport = sandbox
      .stub(nodemailer, 'createTransport')
      .returns({ sendMail } as never)

    const provider = new SmtpProvider({
      host: 'smtp.example.com',
      port: 465,
      secure: true,
      username: 'user',
      password: 'pass',
    })
    const result = await provider.send(message, signal)

    assert.deepEqual(result, { success: true, id: '<smtp-1@example.com>' })
    assert.deepEqual(createTransport.firstCall.args[0], {
      host: 'smtp.example.com',
      port: 465,
      secure: true,
      auth: { user: 'user', pass: 'pass' },
    })
    assert.deepEqual(sendMail.firstCall.args[0], {
      from: '"Acme, Inc" <noreply@example.com>',
      to: message.to,
      subject: 'Hello',
      html: '<p>Hello</p>',
      text: 'Hello',
      replyTo: 'support@example.com',
    })
  })

  test('smtp: a server without credentials is used without auth', ({ assert }) => {
    const createTransport = sandbox.stub(nodemailer, 'createTransport').returns({} as never)

    new SmtpProvider({ host: 'localhost', port: 1025, secure: false })

    assert.isUndefined((createTransport.firstCall.args[0] as { auth?: unknown }).auth)
  })

  test('smtp: stops waiting for the server when the signal fires', async ({ assert }) => {
    const sendMail = sandbox.stub().returns(new Promise(() => {}))
    sandbox.stub(nodemailer, 'createTransport').returns({ sendMail } as never)
    const limit = new AbortController()

    const sending = new SmtpProvider({ host: 'localhost', port: 25, secure: false }).send(
      message,
      limit.signal
    )
    limit.abort(new DOMException('Too slow', 'TimeoutError'))

    await assert.rejects(() => sending, 'Too slow')
  })
})
