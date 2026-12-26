import { test } from '@japa/runner'
import sinon from 'sinon'
import MailService from '#services/mail_service'
import ResendProvider from '#services/providers/mail/resend_provider'
import env from '#start/env'
import logger from '@adonisjs/core/services/logger'

test.group('MailService', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.teardown(() => {
    sandbox.restore()
  })

  test('dev fallback logs metadata without exposing tokenized body content', async ({ assert }) => {
    sandbox.stub(env, 'get').callsFake((key: string, defaultValue?: string) => {
      if (key === 'RESEND_API_KEY') {
        return undefined as never
      }

      if (typeof defaultValue === 'string') {
        return defaultValue as never
      }

      return undefined as never
    })

    const logStub = sandbox.stub(console, 'log')
    sandbox.stub(console, 'warn')

    const service = new MailService()
    const token = 'secret-token-123'

    const result = await service.send({
      to: 'user@example.com',
      subject: 'Reset Password',
      html: `<a href="https://localhost/reset-password?token=${token}">reset</a>`,
      text: `https://localhost/reset-password?token=${token}`,
    })

    assert.isTrue(result.success)

    const output = logStub
      .getCalls()
      .flatMap((call) => call.args.map((arg) => String(arg)))
      .join('\n')

    assert.include(output, 'Body: [redacted]')
    assert.isFalse(output.includes(token))
  })

  test('nothing is sent to a placeholder address', async ({ assert }) => {
    const service = new MailService()
    const send = sandbox.stub().resolves({ success: true, id: 'mail-1' })
    service['provider'] = { name: 'resend', send }
    const mail = { subject: 'Hello', html: '<p>Hello</p>' }

    const result = await service.send({ ...mail, to: 'github_42@oauth.local' })
    assert.isFalse(result.success)
    assert.isFalse(send.called)

    await service.send({ ...mail, to: ['github_42@oauth.local', 'user@example.com'] })
    assert.deepEqual(send.firstCall.args[0].to, ['user@example.com'])
  })

  test('a provider that does not answer ends in a failed send', async ({ assert }) => {
    const limit = new AbortController()
    const timeout = sandbox.stub(AbortSignal, 'timeout').returns(limit.signal)
    const provider = sandbox.stub(globalThis, 'fetch').callsFake(
      (_, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
          limit.abort(new DOMException('Too slow', 'TimeoutError'))
        })
    )
    const service = new MailService()
    service['provider'] = new ResendProvider('re_test')

    const result = await service.send({ to: 'user@example.com', subject: 'Hi', html: '<p>Hi</p>' })

    assert.isFalse(result.success)
    assert.isTrue(provider.calledOnce)
    assert.deepEqual(timeout.args, [[10_000]])
  })

  test('the provider gets the configured sender and the reply-to address', async ({ assert }) => {
    const service = new MailService()
    const send = sandbox.stub().resolves({ success: true, id: 'mail-1' })
    service['provider'] = { name: 'resend', send }

    const result = await service.send({
      to: 'user@example.com',
      subject: 'Hi',
      html: '<p>Hi</p>',
      text: 'Hi',
      replyTo: 'support@example.com',
    })

    assert.deepEqual(result, { success: true, id: 'mail-1' })
    assert.deepEqual(send.firstCall.args[0], {
      from: { email: 'noreply@test.com', name: 'Test App' },
      to: ['user@example.com'],
      subject: 'Hi',
      html: '<p>Hi</p>',
      text: 'Hi',
      replyTo: 'support@example.com',
    })
  })

  test('a refused or failed send is logged with the provider name', async ({ assert }) => {
    const service = new MailService()
    const error = sandbox.stub(logger, 'error')
    const mail = { to: 'user@example.com', subject: 'Hi', html: '<p>Hi</p>' }

    service['provider'] = {
      name: 'postmark',
      send: sandbox.stub().resolves({ success: false, error: 'HTTP 422: Invalid To' }),
    }
    assert.deepEqual(await service.send(mail), { success: false, error: 'HTTP 422: Invalid To' })
    assert.deepEqual(error.lastCall.args, [
      { provider: 'postmark', error: 'HTTP 422: Invalid To' },
      'Mail provider error',
    ])

    service['provider'] = { name: 'smtp', send: sandbox.stub().rejects(new Error('ECONNREFUSED')) }
    assert.deepEqual(await service.send(mail), { success: false, error: 'ECONNREFUSED' })
    assert.deepEqual(error.lastCall.args, [
      { provider: 'smtp', message: 'ECONNREFUSED' },
      'Mail send error',
    ])
  })

  test('the verification mail says that signing in is needed', async ({ assert }) => {
    const service = new MailService()
    const send = sandbox.stub(service, 'send').resolves({ success: true })

    await service.sendVerificationEmail('user@example.com', 'token-1')

    const { html, text } = send.firstCall.args[0]
    for (const body of [html, text ?? '']) {
      assert.include(body, '/verify-email?token=token-1')
      assert.include(body, 'you will be asked to sign in to your account first')
      assert.include(body, '/forgot-password')
    }
  })
})
