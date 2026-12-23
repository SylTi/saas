import { test } from '@japa/runner'
import sinon from 'sinon'
import MfaController from '#controllers/mfa_controller'
import User from '#models/user'

function createContext(setup: Record<string, unknown> | undefined) {
  const user = new User()
  user.id = 7
  user.mfaEnabled = false
  const login = sinon.stub().resolves()

  return {
    auth: { user, use: () => ({ login }) },
    login,
    request: {
      // The validator keeps only the code, whatever else the client posts
      validateUsing: sinon.stub().resolves({ code: '123456' }),
      ip: () => '127.0.0.1',
      header: () => undefined,
    },
    session: { get: sinon.stub().returns(setup), put: sinon.stub(), forget: sinon.stub() },
    response: { ok: sinon.stub(), badRequest: sinon.stub() },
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

  for (const [name, setup] of [
    ['missing', undefined],
    ['expired', { userId: 7, secret: 'S', backupCodeHashes: [], expiresAt: Date.now() - 1 }],
    [
      'started by another user',
      { userId: 8, secret: 'S', backupCodeHashes: [], expiresAt: Date.now() + 60_000 },
    ],
  ] as const) {
    test(`enable rejects a setup that is ${name}`, async ({ assert }) => {
      const controller = new MfaController()
      const ctx = createContext(setup)
      const enable = sandbox.stub(controller['mfaService'], 'enable')

      await controller.enable(ctx as never)

      assert.isFalse(enable.called)
      assert.equal(ctx.response.badRequest.firstCall.args[0].error, 'MfaSetupExpired')
    })
  }
})
