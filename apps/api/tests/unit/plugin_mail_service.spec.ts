import { test } from '@japa/runner'
import sinon from 'sinon'
import { PluginMailError, type PluginMailMessage } from '@saas/plugins-core'
import { auditEventEmitter } from '#services/audit_event_emitter'
import MailService from '#services/mail_service'
import { MAIL_RATE_LIMIT, createPluginMailService } from '#services/plugins/plugin_mail_service'

const message: PluginMailMessage = {
  to: 'lead@example.com',
  subject: 'Your result',
  html: '<p>42</p>',
  text: '42',
}

async function errorCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
    return 'sent'
  } catch (error) {
    if (error instanceof PluginMailError) return error.code
    throw error
  }
}

let nextPlugin = 0

/** The allowance is kept per plugin for the whole run: each test uses its own plugin */
function uniquePluginId(): string {
  nextPlugin += 1
  return `mail-plugin-${Date.now()}-${nextPlugin}`
}

test.group('Plugin mail service', (group) => {
  const sandbox = sinon.createSandbox()
  let send: sinon.SinonStub

  group.each.setup(() => {
    send = sandbox.stub(MailService.prototype, 'send').resolves({ success: true, id: 'msg-1' })
  })

  group.each.teardown(() => {
    sandbox.restore()
  })

  test('hands the mail to the core mail service and returns the provider id', async ({
    assert,
  }) => {
    const mail = createPluginMailService(uniquePluginId())

    const result = await mail.send({ ...message, to: ['a@example.com', 'b@example.com'] })

    assert.deepEqual(result, { id: 'msg-1' })
    assert.isTrue(send.calledOnce)
    assert.deepEqual(send.firstCall.args[0], {
      to: ['a@example.com', 'b@example.com'],
      subject: 'Your result',
      html: '<p>42</p>',
      text: '42',
    })
  })

  test('audits each mail sent, without the addresses', async ({ assert }) => {
    const pluginId = uniquePluginId()
    const emit = sandbox.spy(auditEventEmitter, 'emit')
    const mail = createPluginMailService(pluginId)

    await mail.send(message)

    assert.isTrue(emit.calledOnce)
    const event = emit.firstCall.args[0]
    assert.deepEqual(event.actor, { type: 'plugin', id: pluginId })
    assert.isNull(event.tenantId)
    assert.deepEqual(event.meta, {
      event: 'plugin.mail.sent',
      recipientCount: 1,
      messageId: 'msg-1',
    })
    assert.notInclude(JSON.stringify(event), 'lead@example.com')
  })

  test('a provider failure is an E_MAIL_DELIVERY error and is not audited', async ({ assert }) => {
    send.resolves({ success: false, error: 'Domain not verified' })
    const emit = sandbox.spy(auditEventEmitter, 'emit')
    const mail = createPluginMailService(uniquePluginId())

    const error = await mail.send(message).catch((caught: unknown) => caught)

    assert.instanceOf(error, PluginMailError)
    assert.equal((error as PluginMailError).code, 'E_MAIL_DELIVERY')
    assert.equal((error as PluginMailError).message, 'Domain not verified')
    assert.isFalse(emit.called)
  })

  test('refuses {0}')
    .with([
      ['no recipient', { to: [] }],
      ['more than 5 recipients', { to: Array.from({ length: 6 }, (_, i) => `u${i}@example.com`) }],
      ['a malformed address', { to: 'not-an-address' }],
      ['an address with a line break', { to: 'a@example.com\r\nBcc: x@example.com' }],
      ['a quoted address with a line break', { to: '"a\r\nBcc: x@evil.com"@example.com' }],
      ['a quoted address with a comma', { to: '"a,b@evil.com"@example.com' }],
      ['a quoted address with several commas', { to: '"x, y@evil.com, z@evil.com"@example.com' }],
      ['an address with a display name', { to: 'Lead <lead@example.com>' }],
      ['an account without an email address', { to: 'github_42@oauth.local' }],
      ['an empty subject', { subject: '  ' }],
      ['a subject over 200 characters', { subject: 'x'.repeat(201) }],
      ['a subject on two lines', { subject: 'Hello\r\nBcc: x@example.com' }],
      ['a missing html body', { html: undefined }],
      ['an empty html body', { html: '' }],
      ['a blank html body', { html: ' \n ' }],
      ['an html body over 100 KB', { html: 'x'.repeat(100 * 1024 + 1) }],
      ['a text body over 100 KB', { text: 'é'.repeat(51 * 1024) }],
    ] as Array<[string, Partial<Record<keyof PluginMailMessage, unknown>>]>)
    .run(async ({ assert }, [, overrides]) => {
      const mail = createPluginMailService(uniquePluginId())

      const code = await errorCode(mail.send({ ...message, ...overrides } as PluginMailMessage))

      assert.equal(code, 'E_MAIL_INVALID')
      assert.isFalse(send.called)
    })

  test('allows 60 mails per minute for each plugin', async ({ assert }) => {
    const pluginId = uniquePluginId()
    const mail = createPluginMailService(pluginId)

    for (let sent = 0; sent < MAIL_RATE_LIMIT.requests; sent++) {
      await mail.send(message)
    }

    assert.equal(await errorCode(mail.send(message)), 'E_MAIL_RATE_LIMITED')
    assert.equal(send.callCount, MAIL_RATE_LIMIT.requests)
    // Another plugin has an allowance of its own
    assert.equal(await errorCode(createPluginMailService(uniquePluginId()).send(message)), 'sent')
  })

  test('a refused message does not use the allowance', async ({ assert }) => {
    const mail = createPluginMailService(uniquePluginId())

    for (let attempt = 0; attempt < MAIL_RATE_LIMIT.requests; attempt++) {
      await errorCode(mail.send({ ...message, to: 'nope' }))
    }

    assert.equal(await errorCode(mail.send(message)), 'sent')
  })
})
