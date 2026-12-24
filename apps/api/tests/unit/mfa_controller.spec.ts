import { test } from '@japa/runner'
import sinon from 'sinon'
import MfaController from '#controllers/mfa_controller'
import User from '#models/user'
import { RECENT_SIGN_IN_SECONDS } from '#services/session_user_provider'
import { enableMfaValidator } from '#validators/auth'
import { sessionIdentifier } from './helpers/session.js'

function createContext(setup: Record<string, unknown> | undefined, sessionAge = 0) {
  const user = new User()
  user.id = 7
  user.mfaEnabled = false
  const login = sinon.stub().resolves()
  const get = sinon.stub().returns(setup)
  get.withArgs('auth_web').returns(sessionIdentifier(sessionAge, 0))

  return {
    auth: { user, use: () => ({ login, sessionKeyName: 'auth_web' }) },
    login,
    request: {
      // The validator keeps only the code, whatever else the client posts
      validateUsing: sinon.stub().resolves({ code: '123456' }),
      ip: () => '127.0.0.1',
      header: () => undefined,
    },
    session: { get, put: sinon.stub(), forget: sinon.stub() },
    response: { ok: sinon.stub(), badRequest: sinon.stub(), forbidden: sinon.stub() },
  }
}

test.group('MfaController', (group) => {
  const sandbox = sinon.createSandbox()
  group.each.teardown(() => sandbox.restore())

  test('setup keeps the secret and hashed backup codes in the session', async ({ assert }) => {
    const controller = new MfaController()
    const ctx = createContext(undefined)
    sandbox.stub(controller['mfaService'], 'generateSetup').resolves({
      secret: 'SERVER-SECRET',
      qrCodeDataUrl: 'data:',
      backupCodes: ['ACDEF-GHJKM'],
    })

    await controller.setup(ctx as never)

    const [key, setup] = ctx.session.put.firstCall.args
    assert.equal(key, 'mfa_setup')
    assert.equal(setup.secret, 'SERVER-SECRET')
    assert.equal(setup.userId, 7)
    assert.notInclude(JSON.stringify(setup), 'ACDEF')
  })

  test('setup needs a recent sign-in when the account has no password', async ({ assert }) => {
    const controller = new MfaController()
    const ctx = createContext(undefined, RECENT_SIGN_IN_SECONDS)
    const generateSetup = sandbox.stub(controller['mfaService'], 'generateSetup')

    await controller.setup(ctx as never)

    assert.equal(ctx.response.forbidden.firstCall.args[0].error, 'RecentSignInRequired')
    assert.isFalse(generateSetup.called)
    assert.isFalse(ctx.session.put.called)
  })

  test('setup does not need one when enabling will ask for the password', async ({ assert }) => {
    const controller = new MfaController()
    const ctx = createContext(undefined, RECENT_SIGN_IN_SECONDS)
    ctx.auth.user.password = 'stored-hash'
    sandbox
      .stub(controller['mfaService'], 'generateSetup')
      .resolves({ secret: 'S', qrCodeDataUrl: 'data:', backupCodes: [] })

    await controller.setup(ctx as never)

    assert.isFalse(ctx.response.forbidden.called)
    assert.isTrue(ctx.response.ok.calledOnce)
  })

  test('enable uses the secret issued at setup and renews the session', async ({ assert }) => {
    const controller = new MfaController()
    const ctx = createContext({
      userId: 7,
      secret: 'SERVER-SECRET',
      backupCodeHashes: ['hash'],
      expiresAt: Date.now() + 60_000,
    })
    const enable = sandbox.stub(controller['mfaService'], 'enable').resolves(true)

    await controller.enable(ctx as never)

    assert.isTrue(enable.calledOnceWithExactly(ctx.auth.user, 'SERVER-SECRET', '123456', ['hash']))
    assert.isTrue(ctx.session.forget.calledOnceWithExactly('mfa_setup'))
    assert.isTrue(ctx.login.calledOnceWithExactly(ctx.auth.user))
    assert.isTrue(ctx.response.ok.calledOnce)
  })

  // Setups are built inside each test: an expiry computed when the file loads
  // is already past once the suite takes more than a minute to reach it
  for (const [name, buildSetup] of [
    ['missing', () => undefined],
    [
      'expired',
      () => ({ userId: 7, secret: 'S', backupCodeHashes: [], expiresAt: Date.now() - 1 }),
    ],
    [
      'started by another user',
      () => ({ userId: 8, secret: 'S', backupCodeHashes: [], expiresAt: Date.now() + 60_000 }),
    ],
  ] as const) {
    test(`enable rejects a setup that is ${name}`, async ({ assert }) => {
      const controller = new MfaController()
      const ctx = createContext(buildSetup())
      const enable = sandbox.stub(controller['mfaService'], 'enable')

      await controller.enable(ctx as never)

      assert.isFalse(enable.called)
      assert.equal(ctx.response.badRequest.firstCall.args[0].error, 'MfaSetupExpired')
    })
  }

  const buildValidSetup = () => ({
    userId: 7,
    secret: 'SERVER-SECRET',
    backupCodeHashes: ['hash'],
    expiresAt: Date.now() + 60_000,
  })

  for (const [name, currentPassword, message] of [
    ['missing', undefined, 'Enter your current password to enable MFA'],
    ['wrong', 'wrong-password', 'Current password is incorrect'],
  ] as const) {
    test(`enable rejects a ${name} current password`, async ({ assert }) => {
      const controller = new MfaController()
      const ctx = createContext(buildValidSetup())
      ctx.auth.user.password = 'stored-hash'
      ctx.request.validateUsing.resolves({ code: '123456', currentPassword })
      sandbox.stub(ctx.auth.user, 'verifyPassword').resolves(false)
      const enable = sandbox.stub(controller['mfaService'], 'enable')

      await controller.enable(ctx as never)

      assert.isFalse(enable.called)
      assert.isFalse(ctx.login.called)
      assert.isFalse(ctx.session.forget.called)
      assert.deepEqual(ctx.response.badRequest.firstCall.args[0], {
        error: 'InvalidPassword',
        message,
      })
    })
  }

  test('enable accepts the current password', async ({ assert }) => {
    const controller = new MfaController()
    const ctx = createContext(buildValidSetup())
    ctx.auth.user.password = 'stored-hash'
    ctx.request.validateUsing.resolves({ code: '123456', currentPassword: 'right-password' })
    const verifyPassword = sandbox.stub(ctx.auth.user, 'verifyPassword').resolves(true)
    const enable = sandbox.stub(controller['mfaService'], 'enable').resolves(true)

    await controller.enable(ctx as never)

    assert.isTrue(verifyPassword.calledOnceWithExactly('right-password'))
    assert.isTrue(enable.calledOnce)
    assert.isTrue(ctx.response.ok.calledOnce)
  })

  test('the enable validator keeps the current password and lets it be absent', async ({
    assert,
  }) => {
    assert.deepEqual(await enableMfaValidator.validate({ code: '123456', currentPassword: 'pw' }), {
      code: '123456',
      currentPassword: 'pw',
    })
    assert.deepEqual(await enableMfaValidator.validate({ code: '123456' }), { code: '123456' })
  })
})
