import { test } from '@japa/runner'
import sinon from 'sinon'
import { authenticator } from 'otplib'
import MfaService from '#services/mfa_service'
import User from '#models/user'

test.group('MfaService backup codes', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.teardown(() => {
    sandbox.restore()
  })

  async function enabledUser(service: MfaService, backupCodes: string[]): Promise<User> {
    const user = new User()
    sandbox.stub(user, 'save').resolves(user)
    const secret = authenticator.generateSecret()
    await service.enable(user, secret, authenticator.generate(secret), backupCodes)
    return user
  }

  test('a backup code works once, in any case and with or without its hyphen', async ({
    assert,
  }) => {
    const service = new MfaService()
    const user = await enabledUser(service, ['ABCDE-12345', 'FGHIJ-67890'])

    assert.isTrue(await service.verifyUserMfa(user, 'abcde12345'))
    assert.isFalse(await service.verifyUserMfa(user, 'ABCDE-12345'))
    assert.lengthOf(user.getMfaBackupCodes(), 1)
    assert.isTrue(await service.verifyUserMfa(user, 'FGHIJ-67890'))
    assert.lengthOf(user.getMfaBackupCodes(), 0)
  })

  test('an unknown backup code is refused and spends nothing', async ({ assert }) => {
    const service = new MfaService()
    const user = await enabledUser(service, ['ABCDE-12345'])

    assert.isFalse(await service.verifyUserMfa(user, 'ZZZZZ-99999'))
    assert.lengthOf(user.getMfaBackupCodes(), 1)
  })

  test('a stored entry that is not a hash is refused without an error', async ({ assert }) => {
    const service = new MfaService()
    const user = await enabledUser(service, [])
    user.setMfaBackupCodes(['ABCDE12345'])

    assert.isFalse(await service.verifyUserMfa(user, 'ABCDE-12345'))
  })
})
