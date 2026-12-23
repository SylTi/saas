import { test } from '@japa/runner'
import sinon from 'sinon'
import { errors } from '@adonisjs/auth'
import User from '#models/user'
import AuthService from '#services/auth_service'

test.group('AuthService login', (group) => {
  const sandbox = sinon.createSandbox()
  group.each.teardown(() => sandbox.restore())

  for (const [name, user] of [
    ['an unknown email', null],
    ['an account without a password', Object.assign(new User(), { password: null })],
  ] as const) {
    test(`hashes the password for ${name}`, async ({ assert }) => {
      const service = new AuthService()
      sandbox.stub(service, 'findByEmail').resolves(user)
      const hashDecoy = sandbox.stub(service, 'hashDecoyPassword').resolves()

      const error = await service
        .login('user@example.com', 'password123')
        .catch((reason: unknown) => reason)

      assert.instanceOf(error, errors.E_INVALID_CREDENTIALS)
      assert.isTrue(hashDecoy.calledOnceWithExactly('password123'))
    })
  }

  test('refuses a wrong password', async ({ assert }) => {
    const service = new AuthService()
    const user = Object.assign(new User(), { password: 'hashed' })
    sandbox.stub(user, 'verifyPassword').resolves(false)
    sandbox.stub(service, 'findByEmail').resolves(user)

    const error = await service
      .login('user@example.com', 'password123')
      .catch((reason: unknown) => reason)

    assert.instanceOf(error, errors.E_INVALID_CREDENTIALS)
  })
})
