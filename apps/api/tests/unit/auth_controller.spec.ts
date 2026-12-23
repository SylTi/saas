import { test } from '@japa/runner'
import sinon from 'sinon'
import AuthController from '#controllers/auth_controller'
import User from '#models/user'
import { signInPolicy, SignInPolicyUnavailableError } from '#services/sign_in_policy'

function createUser(): User {
  const user = new User()
  user.id = 7
  user.role = 'user'
  user.mfaEnabled = false
  user.sessionVersion = 2
  return user
}

function createContext(body: Record<string, unknown>, session: Record<string, unknown> = {}) {
  return {
    request: {
      validateUsing: sinon.stub().resolves(body),
      ip: () => '127.0.0.1',
      header: () => undefined,
    },
    auth: { use: sinon.stub() },
    session: {
      get: (key: string) => session[key],
      put: sinon.stub(),
      forget: sinon.stub(),
    },
    response: {
      ok: sinon.stub(),
      unauthorized: sinon.stub(),
      forbidden: sinon.stub(),
    },
  }
}

test.group('AuthController sign-in', (group) => {
  const sandbox = sinon.createSandbox()
  let controller: AuthController
  let complete: sinon.SinonStub
  let recordLoginAttempt: sinon.SinonStub

  group.each.setup(() => {
    controller = new AuthController()
    complete = sandbox.stub(controller['signIn'], 'complete').resolves()
    recordLoginAttempt = sandbox.stub(controller['authService'], 'recordLoginAttempt').resolves()
    const serialize: sinon.SinonStub = sandbox.stub(controller, 'serializeCurrentUser' as never)
    serialize.resolves({ id: 7 })
  })
  group.each.teardown(() => sandbox.restore())

  const credentials = { email: 'user@example.com', password: 'password123' }

  test('login does not sign in when the policy cannot answer', async ({ assert }) => {
    const ctx = createContext(credentials)
    sandbox
      .stub(controller['authService'], 'login')
      .resolves({ user: createUser(), requiresMfa: false })
    sandbox.stub(signInPolicy, 'check').rejects(new SignInPolicyUnavailableError())

    const error = await controller.login(ctx as never).catch((reason: unknown) => reason)

    assert.instanceOf(error, SignInPolicyUnavailableError)
    assert.isFalse(complete.called)
  })

  test('login sends the refusal of the policy', async ({ assert }) => {
    const ctx = createContext(credentials)
    sandbox
      .stub(controller['authService'], 'login')
      .resolves({ user: createUser(), requiresMfa: false })
    sandbox
      .stub(signInPolicy, 'check')
      .resolves({ error: 'Denied', message: 'Use another method', details: { tenantId: 3 } })

    await controller.login(ctx as never)

    assert.isTrue(
      ctx.response.forbidden.calledOnceWithExactly({
        error: 'Denied',
        message: 'Use another method',
        tenantId: 3,
      })
    )
    assert.isFalse(complete.called)
  })

  test('login does not report an internal error as invalid credentials', async ({ assert }) => {
    const ctx = createContext(credentials)
    sandbox.stub(controller['authService'], 'login').rejects(new Error('connection lost'))

    await assert.rejects(() => controller.login(ctx as never), 'connection lost')

    assert.isFalse(ctx.response.unauthorized.called)
    assert.isFalse(recordLoginAttempt.called)
  })

  test('mfaChallenge signs in once the code is verified', async ({ assert }) => {
    const user = createUser()
    user.mfaEnabled = true
    const ctx = createContext(
      { code: '123456' },
      {
        pending_mfa: {
          userId: 7,
          sessionVersion: 2,
          method: 'google',
          expiresAt: Date.now() + 60_000,
        },
      }
    )
    sandbox.stub(User, 'find').resolves(user)
    sandbox.stub(controller['mfaService'], 'verifyUserMfa').resolves(true)

    await controller.mfaChallenge(ctx as never)

    assert.isTrue(complete.calledOnceWithExactly(ctx, user, 'google', true))
    assert.isTrue(ctx.response.ok.calledOnce)
  })

  test('mfaChallenge refuses an invalid code', async ({ assert }) => {
    const ctx = createContext(
      { code: '123456' },
      {
        pending_mfa: {
          userId: 7,
          sessionVersion: 2,
          method: 'google',
          expiresAt: Date.now() + 60_000,
        },
      }
    )
    sandbox.stub(User, 'find').resolves(createUser())
    sandbox.stub(controller['mfaService'], 'verifyUserMfa').resolves(false)

    await controller.mfaChallenge(ctx as never)

    assert.equal(ctx.response.unauthorized.firstCall.args[0].error, 'InvalidMfaCode')
    assert.isFalse(complete.called)
  })

  for (const [name, pending] of [
    ['missing', undefined],
    ['expired', { userId: 7, sessionVersion: 2, method: 'google', expiresAt: Date.now() - 1 }],
    [
      'older than a credential change',
      { userId: 7, sessionVersion: 1, method: 'google', expiresAt: Date.now() + 60_000 },
    ],
  ] as const) {
    test(`mfaChallenge refuses a challenge that is ${name}`, async ({ assert }) => {
      const ctx = createContext({ code: '123456' }, { pending_mfa: pending })
      sandbox.stub(User, 'find').resolves(createUser())
      const verify = sandbox.stub(controller['mfaService'], 'verifyUserMfa')

      await controller.mfaChallenge(ctx as never)

      assert.equal(ctx.response.unauthorized.firstCall.args[0].error, 'MfaChallengeExpired')
      assert.isFalse(verify.called)
      assert.isFalse(complete.called)
    })
  }

  test('logoutAll revokes every session', async ({ assert }) => {
    const user = createUser()
    const save = sandbox.stub(user, 'save').resolves(user)
    const logout = sandbox.stub(controller, 'logout').resolves()

    await controller.logoutAll({ auth: { user } } as never)

    assert.equal(user.sessionVersion, 3)
    assert.isTrue(save.calledOnce)
    assert.isTrue(logout.calledOnce)
  })
})
