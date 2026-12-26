import { test } from '@japa/runner'
import request from 'supertest'
import sinon from 'sinon'
import env from '#start/env'
import PasswordResetToken from '#models/password_reset_token'
import MailService from '#services/mail_service'
import { truncateAllTables } from '../bootstrap.js'
import { BASE_URL, createUser, uniqueId } from './helpers/plugin_purchase_fixtures.js'

test.group('Password reset request', (group) => {
  let mail: sinon.SinonStub

  group.each.setup(async () => {
    await truncateAllTables()
    mail = sinon
      .stub(MailService.prototype, 'sendPasswordResetEmail')
      .resolves({ success: true, id: 'mail-1' })
  })
  group.each.teardown(() => sinon.restore())

  function requestReset(body: Record<string, unknown>): request.Test {
    return request(BASE_URL)
      .post('/api/v1/auth/forgot-password')
      .set('Accept', 'application/json')
      .send(body)
  }

  test('mails a one-hour link that sets a new password', async ({ assert }) => {
    const user = await createUser()

    await requestReset({ email: user.email }).expect(200)

    assert.isTrue(mail.calledOnceWithExactly(user.email, sinon.match.string, undefined))
    const token = mail.firstCall.args[1] as string
    const [row, ...others] = await PasswordResetToken.all()
    assert.lengthOf(others, 0)
    assert.equal(row.userId, user.id)
    assert.notEqual(row.token, token)
    assert.closeTo(row.expiresAt.diffNow('minutes').minutes, 60, 1)

    await request(BASE_URL)
      .post('/api/v1/auth/reset-password')
      .send({ token, password: 'newpassword123', passwordConfirmation: 'newpassword123' })
      .expect(200)
    await request(BASE_URL)
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: 'newpassword123' })
      .expect(200)
  })

  test('a new request replaces the previous link', async ({ assert }) => {
    const user = await createUser()

    await requestReset({ email: user.email }).expect(200)
    await requestReset({ email: user.email }).expect(200)

    const [first, second] = mail.args.map(([, token]) => token as string)
    assert.isNull(await PasswordResetToken.findByPlainToken(first))
    assert.isNotNull(await PasswordResetToken.findByPlainToken(second))
  })

  test('does not reveal whether an address has an account', async ({ assert }) => {
    const user = await createUser()
    // The answer must not wait for the mail either
    mail.returns(new Promise(() => {}))

    const answers = []
    for (const email of [user.email, `${uniqueId()}@example.com`]) {
      const startedAt = performance.now()
      const { status, body, headers } = await requestReset({ email })
      // Both answers are held back for the same time. The margin covers timer rounding
      assert.isAtLeast(performance.now() - startedAt, 590)
      answers.push({ status, body, headers: Object.keys(headers).sort() })
    }

    assert.equal(answers[0].status, 200)
    assert.deepEqual(answers[1], answers[0])
    assert.equal(mail.callCount, 1)
    assert.lengthOf(await PasswordResetToken.all(), 1)
  })

  /** Only the limit per account reads the environment on each request */
  function enforceAccountLimit(): void {
    const get = env.get.bind(env)
    const stub: sinon.SinonStub = sinon.stub(env, 'get')
    stub.callsFake((key: never, defaultValue: never) =>
      key === 'NODE_ENV' ? 'production' : get(key, defaultValue)
    )
  }

  test('an account gets five mails per hour and the last link keeps working', async ({
    assert,
  }) => {
    const user = await createUser()
    const other = await createUser()
    enforceAccountLimit()

    const answers = []
    for (let count = 0; count < 7; count++) {
      const startedAt = performance.now()
      // Every spelling of the address counts for the same account
      const email = count % 2 ? user.email.toUpperCase() : user.email
      const { status, body, headers } = await requestReset({ email })
      assert.isAtLeast(performance.now() - startedAt, 590)
      answers.push({ status, body, headers: Object.keys(headers).sort() })
    }

    assert.equal(mail.callCount, 5)
    assert.equal(answers[0].status, 200)
    for (const answer of answers) {
      assert.deepEqual(answer, answers[0])
    }
    const token = mail.lastCall.args[1] as string
    await request(BASE_URL)
      .post('/api/v1/auth/reset-password')
      .send({ token, password: 'newpassword123', passwordConfirmation: 'newpassword123' })
      .expect(200)

    await requestReset({ email: other.email }).expect(200)
    assert.equal(mail.callCount, 6)
  }).timeout(20_000)

  test('a mail that cannot be sent does not change the answer', async ({ assert }) => {
    const user = await createUser()
    mail.rejects(new Error('mail provider down'))

    const known = await requestReset({ email: user.email }).expect(200)
    const unknown = await requestReset({ email: `${uniqueId()}@example.com` }).expect(200)

    assert.deepEqual(known.body, unknown.body)
  })

  for (const [name, body] of [
    ['a missing address', {}],
    ['a malformed address', { email: 'not-an-email' }],
  ] as const) {
    test(`refuses ${name}`, async ({ assert }) => {
      const response = await requestReset(body).expect(422)

      assert.equal(response.body.errors[0].field, 'email')
      assert.isFalse(mail.called)
    })
  }
})
