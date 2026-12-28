import { test } from '@japa/runner'
import sinon from 'sinon'
import { PluginMailContactsError } from '@saas/plugins-core'
import env from '#start/env'
import MailContactsService from '#services/mail_contacts_service'
import { placeholderEmail } from '#utils/email'
import { createPluginMailContactsService } from '#services/plugins/plugin_mail_contacts_service'

async function failure(promise: Promise<unknown>): Promise<PluginMailContactsError> {
  try {
    await promise
  } catch (error) {
    if (error instanceof PluginMailContactsError) return error
    throw error
  }
  throw new Error('The call did not fail')
}

test.group('Plugin mail contacts service', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.teardown(() => {
    sandbox.restore()
  })

  function useEnv(values: Record<string, unknown>) {
    sandbox
      .stub(env, 'get')
      .callsFake(((key: string, defaultValue?: unknown) => values[key] ?? defaultValue) as never)
  }

  test('calls the configured provider on its list', async ({ assert }) => {
    useEnv({ MAIL_PROVIDER: 'brevo', BREVO_API_KEY: 'xkeysib-key', BREVO_LIST_ID: 7 })
    const fetch = sandbox.stub(globalThis, 'fetch').resolves(new Response(null, { status: 204 }))
    const contacts = createPluginMailContactsService()

    assert.isTrue(contacts.available)
    assert.deepEqual(await contacts.add('lead@example.com'), { done: true })

    const [url, init] = fetch.firstCall.args
    assert.equal(String(url), 'https://api.brevo.com/v3/contacts')
    assert.deepEqual(JSON.parse(init?.body as string), {
      email: 'lead@example.com',
      listIds: [7],
      updateEnabled: true,
    })
    // Bounded by the timeout of the mail service
    assert.instanceOf(init?.signal, AbortSignal)
  })

  test('a provider without a list API is unavailable and calls nothing', async ({ assert }) => {
    useEnv({ MAIL_PROVIDER: 'postmark', POSTMARK_SERVER_TOKEN: 'pm-token' })
    const fetch = sandbox.stub(globalThis, 'fetch')
    const contacts = createPluginMailContactsService()

    assert.isFalse(contacts.available)
    assert.deepEqual(await contacts.unsubscribe('lead@example.com'), {
      done: false,
      reason: 'MAIL_PROVIDER "postmark" has no contact list API',
    })
    assert.isTrue(fetch.notCalled)
  })

  test('a provider without its list setting is unavailable, naming it', async ({ assert }) => {
    useEnv({ MAIL_PROVIDER: 'sendgrid', SENDGRID_API_KEY: 'SG.key' })
    const contacts = createPluginMailContactsService()

    assert.isFalse(contacts.available)
    assert.deepEqual(await contacts.add('lead@example.com'), {
      done: false,
      reason:
        'MAIL_PROVIDER is "sendgrid" but SENDGRID_LIST_ID, SENDGRID_UNSUBSCRIBE_GROUP_ID are not set',
    })
  })

  test('MAIL_PROVIDER=log logs the calls', async ({ assert }) => {
    useEnv({ MAIL_PROVIDER: 'log' })
    const fetch = sandbox.stub(globalThis, 'fetch')
    const contacts = createPluginMailContactsService()

    assert.isTrue(contacts.available)
    assert.deepEqual(await contacts.remove('lead@example.com'), { done: true })
    assert.isTrue(fetch.notCalled)
  })

  test('refuses what is not a plain email address before any call', async ({ assert }) => {
    const run = sandbox.stub(MailContactsService.prototype, 'run')
    const contacts = createPluginMailContactsService()

    for (const email of [
      '',
      'not-an-email',
      '"a,b"@example.com',
      'a@example.com\nBcc: b@example.com',
      42,
      placeholderEmail('github', '123'),
    ]) {
      const error = await failure(contacts.add(email as string))
      assert.equal(error.code, 'E_CONTACTS_INVALID', String(email))
    }
    assert.isTrue(run.notCalled)
  })

  test('a provider failure rejects with E_CONTACTS_DELIVERY, saying if it can be retried', async ({
    assert,
  }) => {
    sandbox
      .stub(MailContactsService.prototype, 'run')
      .onFirstCall()
      .resolves({ status: 'failed', error: 'HTTP 429: Too many requests', retryable: true })
      .onSecondCall()
      .resolves({ status: 'failed', error: 'HTTP 400: List not found', retryable: false })
    const contacts = createPluginMailContactsService()

    const transient = await failure(contacts.add('lead@example.com'))
    assert.equal(transient.code, 'E_CONTACTS_DELIVERY')
    assert.equal(transient.message, 'HTTP 429: Too many requests')
    assert.isTrue(transient.retryable)

    const final = await failure(contacts.add('lead@example.com'))
    assert.isFalse(final.retryable)
  })

  test('an unreachable provider can be retried', async ({ assert }) => {
    useEnv({ MAIL_PROVIDER: 'resend', RESEND_API_KEY: 're_key', RESEND_SEGMENT_ID: 'segment-1' })
    sandbox.stub(globalThis, 'fetch').rejects(new TypeError('fetch failed'))
    const contacts = createPluginMailContactsService()

    const error = await failure(contacts.unsubscribe('lead@example.com'))

    assert.equal(error.code, 'E_CONTACTS_DELIVERY')
    assert.equal(error.message, 'fetch failed')
    assert.isTrue(error.retryable)
  })

  test('parses the webhook notices of the configured provider', ({ assert }) => {
    useEnv({ MAIL_PROVIDER: 'postmark', POSTMARK_SERVER_TOKEN: 'pm-token' })
    const contacts = createPluginMailContactsService()

    assert.deepEqual(
      contacts.parseNotices({
        RecordType: 'SpamComplaint',
        Type: 'SpamComplaint',
        Email: 'lead@example.com',
      }),
      [{ email: 'lead@example.com', reason: 'complained' }]
    )
    // Notices of another provider are not read
    assert.deepEqual(contacts.parseNotices({ event: 'spam', email: 'lead@example.com' }), [])
  })

  test('a SendGrid group unsubscribe counts only for the configured group', ({ assert }) => {
    useEnv({ MAIL_PROVIDER: 'sendgrid', SENDGRID_UNSUBSCRIBE_GROUP_ID: 42 })
    const contacts = createPluginMailContactsService()
    const event = (groupId: number) => [
      { email: 'lead@example.com', event: 'group_unsubscribe', asm_group_id: groupId },
    ]

    assert.deepEqual(contacts.parseNotices(event(42)), [
      { email: 'lead@example.com', reason: 'unsubscribed' },
    ])
    assert.deepEqual(contacts.parseNotices(event(7)), [])
  })
})
