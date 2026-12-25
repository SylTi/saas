import { test } from '@japa/runner'
import sinon from 'sinon'
import { authenticator } from 'otplib'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import User from '#models/user'
import MfaService from '#services/mfa_service'

test.group('MfaService', (group) => {
  const sandbox = sinon.createSandbox()
  const service = new MfaService()
  const secret = authenticator.generateSecret()
  let storedUser: User
  let forUpdate: sinon.SinonStub

  group.each.setup(() => {
    sandbox.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] })

    storedUser = new User()
    storedUser.id = 7
    storedUser.mfaEnabled = true
    storedUser.mfaSecret = secret
    storedUser.mfaLastTimeStep = null
    storedUser.setMfaBackupCodes(service.hashBackupCodes(['ACDEF-GHJKM', 'NPQRT-UVWXY']))
    sandbox.stub(storedUser, 'save').resolves(storedUser)

    const trx = {} as TransactionClientContract
    sandbox.stub(User, 'getRlsTransaction').returns(trx)
    forUpdate = sandbox.stub().returns({ first: async () => storedUser })
    sandbox
      .stub(User, 'query')
      .withArgs({ client: trx })
      .returns({ where: () => ({ forUpdate }) } as never)
  })

  group.each.teardown(() => sandbox.restore())

  test('accepts a TOTP code once', async ({ assert }) => {
    const code = authenticator.generate(secret)

    assert.isTrue(await service.verifyUserMfa(storedUser, code))
    assert.isFalse(await service.verifyUserMfa(storedUser, code))
  })

  test('accepts the code of the next time step', async ({ assert }) => {
    assert.isTrue(await service.verifyUserMfa(storedUser, authenticator.generate(secret)))

    sandbox.clock.tick(30_000)

    assert.isTrue(await service.verifyUserMfa(storedUser, authenticator.generate(secret)))
  })

  test('accepts a backup code once, with the user row locked', async ({ assert }) => {
    assert.isTrue(await service.verifyUserMfa(storedUser, 'acdefghjkm'))
    assert.isFalse(await service.verifyUserMfa(storedUser, 'ACDEF-GHJKM'))
    assert.lengthOf(storedUser.getMfaBackupCodes(), 1)
    assert.equal(forUpdate.callCount, 2)
  })

  test('an unknown backup code is refused and spends nothing', async ({ assert }) => {
    assert.isFalse(await service.verifyUserMfa(storedUser, 'ZZZZZ-99999'))
    assert.lengthOf(storedUser.getMfaBackupCodes(), 2)
  })

  test('a stored entry that is not a hash is refused without an error', async ({ assert }) => {
    storedUser.setMfaBackupCodes(['ACDEFGHJKM'])

    assert.isFalse(await service.verifyUserMfa(storedUser, 'ACDEF-GHJKM'))
  })

  test('refuses the code that enabled MFA', async ({ assert }) => {
    const code = authenticator.generate(secret)

    assert.isTrue(await service.enable(storedUser, secret, code, []))
    assert.isFalse(await service.verifyUserMfa(storedUser, code))
  })
})
