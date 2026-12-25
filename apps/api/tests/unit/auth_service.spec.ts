import { test } from '@japa/runner'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import { errors } from '@adonisjs/auth'
import AuthToken from '#models/auth_token'
import EmailVerificationToken from '#models/email_verification_token'
import OAuthAccount from '#models/oauth_account'
import PasswordResetToken from '#models/password_reset_token'
import TenantMembership from '#models/tenant_membership'
import User from '#models/user'
import AuthService from '#services/auth_service'
import { systemOps } from '#services/system_operation_service'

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

test.group('AuthService resetPassword', (group) => {
  const sandbox = sinon.createSandbox()
  group.each.teardown(() => sandbox.restore())

  function createUser(emailVerified: boolean): User {
    const user = new User()
    user.id = 7
    user.password = 'old-password'
    user.emailVerified = emailVerified
    user.mfaEnabled = true
    user.mfaSecret = 'secret'
    user.mfaBackupCodes = '[]'
    user.sessionVersion = 2
    user.$isPersisted = true
    user.$hydrateOriginals()
    return user
  }

  /** Replace the delete query of a model, and return the stub of its delete() */
  function stubDelete(model: { query: unknown }): sinon.SinonStub {
    const query = { where: sinon.stub().returnsThis(), delete: sinon.stub().resolves() }
    sandbox.stub(model as { query: () => unknown }, 'query').returns(query)
    return query.delete
  }

  function stubDatabase(service: AuthService, user: User) {
    const trx = { rawQuery: sinon.stub().resolves() }
    const inTransaction = sandbox
      .stub(systemOps, 'withSystemContext')
      .callsFake((callback) => callback(trx as never))
    sandbox.stub(service, 'verifyPasswordResetToken').resolves(user)

    const userQuery = {
      where: sinon.stub().returnsThis(),
      forUpdate: sinon.stub().returnsThis(),
      firstOrFail: sinon.stub().resolves(user),
    }
    sandbox.stub(User, 'query').returns(userQuery as never)
    const useTransaction = sandbox.stub(user, 'useTransaction').returnsThis()
    sandbox.stub(user, 'save').callsFake(async () => {
      User.revokeSessionsOnCredentialChange(user)
      user.$hydrateOriginals()
      return user
    })

    sandbox
      .stub(TenantMembership, 'query')
      .returns({ where: sinon.stub().resolves([{ tenantId: 3 }]) } as never)

    return {
      trx,
      inTransaction,
      useTransaction,
      deleteUsedToken: sandbox.stub(PasswordResetToken, 'deleteByPlainToken').resolves(),
      deleteProviders: stubDelete(OAuthAccount),
      deleteApiTokens: stubDelete(AuthToken),
      deleteResetTokens: stubDelete(PasswordResetToken),
      deleteVerificationTokens: stubDelete(EmailVerificationToken),
    }
  }

  test('hands an unverified account over before setting the password', async ({ assert }) => {
    const service = new AuthService()
    const user = createUser(false)
    const database = stubDatabase(service, user)

    const result = await service.resetPassword('token', 'new-password')

    assert.strictEqual(result, user)
    assert.equal(user.password, 'new-password')
    assert.isTrue(user.emailVerified)
    assert.exists(user.emailVerifiedAt)
    assert.isFalse(user.mfaEnabled)
    assert.isNull(user.mfaSecret)
    assert.isNull(user.mfaBackupCodes)
    assert.isAbove(user.sessionVersion, 2)
    assert.isTrue(database.deleteProviders.calledOnce)
    assert.isTrue(database.deleteApiTokens.calledOnce)
    assert.isTrue(database.deleteResetTokens.calledOnce)
    assert.isTrue(database.deleteVerificationTokens.calledOnce)
    assert.isTrue(database.inTransaction.calledOnce)
    assert.isTrue(database.useTransaction.alwaysCalledWithExactly(database.trx as never))
  })

  test('only changes the password and ends the sessions of a verified account', async ({
    assert,
  }) => {
    const service = new AuthService()
    const user = createUser(true)
    const database = stubDatabase(service, user)

    const result = await service.resetPassword('token', 'new-password')

    assert.strictEqual(result, user)
    assert.equal(user.password, 'new-password')
    assert.equal(user.sessionVersion, 3)
    assert.isTrue(user.mfaEnabled)
    assert.equal(user.mfaSecret, 'secret')
    assert.isFalse(database.deleteProviders.called)
    assert.isFalse(database.deleteApiTokens.called)
    assert.isTrue(database.deleteUsedToken.calledOnceWithExactly('token'))
  })

  test('does not set the password when the account cannot be handed over', async ({ assert }) => {
    const service = new AuthService()
    const user = createUser(false)
    const database = stubDatabase(service, user)
    sandbox.stub(service, 'claimUnverifiedAccount').rejects(new Error('claim failed'))

    await assert.rejects(() => service.resetPassword('token', 'new-password'), 'claim failed')
    assert.equal(user.password, 'old-password')
    assert.isFalse(database.deleteUsedToken.called)
  })

  test('changes nothing for an invalid token', async ({ assert }) => {
    const service = new AuthService()
    sandbox.stub(service, 'verifyPasswordResetToken').resolves(null)
    const inTransaction = sandbox.stub(systemOps, 'withSystemContext')

    assert.isNull(await service.resetPassword('token', 'new-password'))
    assert.isFalse(inTransaction.called)
  })
})

test.group('AuthService changePassword', (group) => {
  const sandbox = sinon.createSandbox()
  group.each.teardown(() => sandbox.restore())

  function createUser(password: string | null): { user: User; save: sinon.SinonStub } {
    const user = Object.assign(new User(), { id: 7, password })
    return { user, save: sandbox.stub(user, 'save').resolves(user) }
  }

  test('a session alone cannot set the first password', async ({ assert }) => {
    const { user, save } = createUser(null)

    assert.isFalse(await new AuthService().changePassword(user, 'anything', 'new-password'))
    assert.isNull(user.password)
    assert.isFalse(save.called)
  })

  test('requires the current password: {0}')
    .with([
      ['correct', true],
      ['wrong', false],
    ] as Array<[string, boolean]>)
    .run(async ({ assert }, [, isValid]) => {
      const { user, save } = createUser('hashed')
      sandbox.stub(user, 'verifyPassword').resolves(isValid)

      const changed = await new AuthService().changePassword(user, 'current', 'new-password')

      assert.equal(changed, isValid)
      assert.equal(user.password, isValid ? 'new-password' : 'hashed')
      assert.equal(save.called, isValid)
    })
})

test.group('AuthService verifyEmail', (group) => {
  const sandbox = sinon.createSandbox()
  group.each.teardown(() => sandbox.restore())

  function createUser(id: number): { user: User; save: sinon.SinonStub } {
    const user = Object.assign(new User(), { id, emailVerified: false })
    return { user, save: sandbox.stub(user, 'save').resolves(user) }
  }

  /** Make every lookup find a token of user 7, and return the stub that deletes it */
  function stubToken(expiresAt: DateTime): sinon.SinonStub {
    const token = Object.assign(new EmailVerificationToken(), { userId: 7, expiresAt })
    sandbox.stub(EmailVerificationToken, 'findByPlainToken').resolves(token)
    return sandbox.stub(EmailVerificationToken, 'deleteByPlainToken').resolves()
  }

  test('verifies the account that the token was sent for', async ({ assert }) => {
    const { user, save } = createUser(7)
    const deleteToken = stubToken(DateTime.now().plus({ hours: 1 }))

    assert.isTrue(await new AuthService().verifyEmail('token', user))
    assert.isTrue(user.emailVerified)
    assert.exists(user.emailVerifiedAt)
    assert.isTrue(save.calledOnce)
    assert.isTrue(deleteToken.calledOnceWithExactly('token'))
  })

  for (const [name, userId, hours] of [
    ['another account', 8, 1],
    ['the account once it has expired', 7, -1],
  ] as const) {
    test(`refuses a token for ${name}, and keeps it`, async ({ assert }) => {
      const { user, save } = createUser(userId)
      const deleteToken = stubToken(DateTime.now().plus({ hours }))

      assert.isFalse(await new AuthService().verifyEmail('token', user))
      assert.isFalse(user.emailVerified)
      assert.isFalse(save.called)
      assert.isFalse(deleteToken.called)
    })
  }

  test('refuses an unknown token', async ({ assert }) => {
    const { user, save } = createUser(7)
    sandbox.stub(EmailVerificationToken, 'findByPlainToken').resolves(null)

    assert.isFalse(await new AuthService().verifyEmail('token', user))
    assert.isFalse(save.called)
  })
})
