import { test } from '@japa/runner'
import request from 'supertest'
import sinon from 'sinon'
import { authenticator } from 'otplib'
import User from '#models/user'
import { AUDIT_EVENT_TYPES } from '#constants/audit_events'
import { AuditContext } from '#services/audit_context'
import { RECENT_SIGN_IN_SECONDS } from '#services/session_user_provider'
import MfaService from '#services/mfa_service'
import { truncateAllTables } from '../bootstrap.js'
import {
  adminDb,
  BASE_URL,
  createUser,
  loginAndGetCookie,
} from './helpers/plugin_purchase_fixtures.js'

const BACKUP_CODES = ['ACDEF-GHJKM', 'NPQRT-UVWXY', '23467-9ACDE']

async function createMfaUser(): Promise<{ user: User; secret: string }> {
  const user = await createUser()
  const secret = authenticator.generateSecret()
  user.mfaEnabled = true
  user.mfaSecret = secret
  user.setMfaBackupCodes(new MfaService().hashBackupCodes(BACKUP_CODES))
  await user.save()
  return { user, secret }
}

function login(user: User, mfaCode?: string): request.Test {
  return request(BASE_URL)
    .post('/api/v1/auth/login')
    .set('Accept', 'application/json')
    .send({ email: user.email, password: 'password123', mfaCode })
}

async function signIn(user: User, mfaCode: string): Promise<string[]> {
  const response = await login(user, mfaCode).expect(200)
  return response.headers['set-cookie'] as unknown as string[]
}

function post(
  action: 'setup' | 'enable' | 'disable' | 'regenerate-backup-codes',
  cookies: string[],
  body: Record<string, unknown>
): request.Test {
  return request(BASE_URL)
    .post(`/api/v1/auth/mfa/${action}`)
    .set('Accept', 'application/json')
    .set('Cookie', cookies)
    .send(body)
}

async function assertSession(cookies: string[], status: 200 | 401): Promise<void> {
  await request(BASE_URL).get('/api/v1/auth/me').set('Cookie', cookies).expect(status)
}

/** Second factor as it is stored, without the decryption of the model */
async function storedMfa(user: User): Promise<Record<string, unknown>> {
  return adminDb()
    .from('users')
    .where('id', user.id)
    .select('mfa_enabled', 'mfa_secret', 'mfa_backup_codes')
    .firstOrFail()
}

test.group('Two-factor management', (group) => {
  let clock: sinon.SinonFakeTimers

  group.each.setup(async () => {
    await truncateAllTables()
    // An authenticator code must not expire between its creation and its check
    clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
  })
  group.each.teardown(() => sinon.restore())

  test('disabling forgets the second factor and ends the other sessions', async ({ assert }) => {
    const { user, secret } = await createMfaUser()
    const current = await signIn(user, BACKUP_CODES[0])
    const other = await signIn(user, BACKUP_CODES[1])
    const audit = sinon.spy(AuditContext.prototype, 'emit')

    const response = await post('disable', current, {
      code: authenticator.generate(secret),
    }).expect(200)

    assert.deepEqual(response.body.data, { mfaEnabled: false })
    assert.deepEqual(await storedMfa(user), {
      mfa_enabled: false,
      mfa_secret: null,
      mfa_backup_codes: null,
    })
    assert.isTrue(
      audit.calledOnceWith(AUDIT_EVENT_TYPES.AUTH_MFA_DISABLE, { type: 'user', id: user.id })
    )
    await assertSession(other, 401)
    await assertSession(current, 401)
    await assertSession(response.headers['set-cookie'] as unknown as string[], 200)
    const signedIn = await login(user).expect(200)
    assert.equal(signedIn.body.data.id, user.id)
  })

  async function signInWithoutPassword(): Promise<{ user: User; cookies: string[] }> {
    const user = await createUser()
    const cookies = await loginAndGetCookie(user.email)
    // Not through the model, which would end the session
    await adminDb().from('users').where('id', user.id).update({ password: null })
    return { user, cookies }
  }

  test('an account without a password cannot enable it with an old session', async ({ assert }) => {
    const { user, cookies } = await signInWithoutPassword()
    clock.tick(RECENT_SIGN_IN_SECONDS * 1000)

    const setup = await post('setup', cookies, {}).expect(403)
    const enable = await post('enable', cookies, { code: '123456' }).expect(400)

    assert.equal(setup.body.error, 'RecentSignInRequired')
    assert.equal(enable.body.error, 'MfaSetupExpired')
    const stored = await storedMfa(user)
    assert.isFalse(stored.mfa_enabled)
    await assertSession(cookies, 200)
  })

  test('an account without a password enables it after a recent sign-in', async ({ assert }) => {
    const { user, cookies } = await signInWithoutPassword()

    const setup = await post('setup', cookies, {}).expect(200)
    const code = authenticator.generate(setup.body.data.secret)
    await post('enable', setup.headers['set-cookie'] as unknown as string[], { code }).expect(200)

    const stored = await storedMfa(user)
    assert.isTrue(stored.mfa_enabled)
  })

  test('disabling accepts an unused backup code', async ({ assert }) => {
    const { user } = await createMfaUser()
    const cookies = await signIn(user, BACKUP_CODES[0])

    await post('disable', cookies, { code: BACKUP_CODES[1] }).expect(200)

    const stored = await storedMfa(user)
    assert.isFalse(stored.mfa_enabled)
  })

  test('regenerating replaces every backup code and keeps the session', async ({ assert }) => {
    const { user, secret } = await createMfaUser()
    const cookies = await signIn(user, BACKUP_CODES[0])

    const response = await post('regenerate-backup-codes', cookies, {
      code: authenticator.generate(secret),
    }).expect(200)

    const codes = response.body.data.backupCodes as string[]
    assert.equal(new Set(codes).size, 10)
    const stored = await storedMfa(user)
    assert.isTrue(stored.mfa_enabled)
    assert.deepEqual(
      JSON.parse(stored.mfa_backup_codes as string),
      new MfaService().hashBackupCodes(codes)
    )
    await assertSession(cookies, 200)
    await login(user, BACKUP_CODES[1]).expect(401)
    await signIn(user, codes[0])
  })

  for (const action of ['disable', 'regenerate-backup-codes'] as const) {
    test(`${action} refuses a wrong or already used code and changes nothing`, async ({
      assert,
    }) => {
      const { user, secret } = await createMfaUser()
      const usedCode = authenticator.generate(secret)
      const cookies = await signIn(user, usedCode)
      await signIn(user, BACKUP_CODES[0])
      const before = await storedMfa(user)

      const otherSecret = authenticator.generateSecret()
      for (const code of [authenticator.generate(otherSecret), usedCode, BACKUP_CODES[0]]) {
        const response = await post(action, cookies, { code }).expect(400)
        assert.equal(response.body.error, 'InvalidCode')
      }

      assert.deepEqual(await storedMfa(user), before)
      await assertSession(cookies, 200)
    })

    test(`${action} needs a session`, async ({ assert }) => {
      const { user } = await createMfaUser()
      const before = await storedMfa(user)

      await post(action, [], { code: BACKUP_CODES[0] }).expect(401)

      assert.deepEqual(await storedMfa(user), before)
    })

    test(`${action} needs a code of a valid length`, async ({ assert }) => {
      const { user } = await createMfaUser()
      const cookies = await signIn(user, BACKUP_CODES[0])

      for (const body of [{}, { code: '12345' }, { code: '123456789012' }]) {
        const response = await post(action, cookies, body).expect(422)
        assert.equal(response.body.errors[0].field, 'code')
      }
      const stored = await storedMfa(user)
      assert.isTrue(stored.mfa_enabled)
    })

    test(`${action} is refused without a second factor`, async ({ assert }) => {
      const user = await createUser()
      const cookies = await loginAndGetCookie(user.email)

      const response = await post(action, cookies, { code: '123456' }).expect(400)

      assert.equal(response.body.error, 'MfaNotEnabled')
      const stored = await storedMfa(user)
      assert.isNull(stored.mfa_backup_codes)
      await assertSession(cookies, 200)
    })
  }
})
