import { test } from '@japa/runner'
import sinon from 'sinon'
import User from '#models/user'
import type { HttpContext } from '@adonisjs/core/http'
import {
  hasRecentSignIn,
  MAX_SESSION_LIFETIME_SECONDS,
  RECENT_SIGN_IN_SECONDS,
  RevocableSessionUserProvider,
} from '#services/session_user_provider'

function persistedUser(attributes: Record<string, unknown> = {}): User {
  return User.$createFromAdapterResult({
    id: 7,
    password: 'hashed',
    mfa_enabled: false,
    session_version: 3,
    ...attributes,
  }) as User
}

test.group('RevocableSessionUserProvider', (group) => {
  const sandbox = sinon.createSandbox()
  const provider = new RevocableSessionUserProvider({ model: () => import('#models/user') })

  group.each.teardown(() => sandbox.restore())

  async function issueSession(user: User): Promise<string> {
    const guardUser = await provider.createUserForGuard(user)
    return String(guardUser.getId())
  }

  test('accepts a session of the current version', async ({ assert }) => {
    const user = persistedUser()
    sandbox.stub(User, 'find').withArgs(7).resolves(user)

    const guardUser = await provider.findById(await issueSession(user))

    assert.strictEqual(guardUser?.getOriginal(), user)
  })

  test('refuses a session issued before the sessions were revoked', async ({ assert }) => {
    const user = persistedUser()
    sandbox.stub(User, 'find').resolves(user)
    const sessionId = await issueSession(user)

    user.revokeSessions()

    assert.isNull(await provider.findById(sessionId))
  })

  test('refuses a session older than the absolute lifetime', async ({ assert }) => {
    const user = persistedUser()
    sandbox.stub(User, 'find').resolves(user)
    const clock = sandbox.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
    const sessionId = await issueSession(user)

    clock.tick(MAX_SESSION_LIFETIME_SECONDS * 1000)

    assert.isNull(await provider.findById(sessionId))
  })

  function contextOf(identifier: string | undefined): HttpContext {
    return {
      auth: { use: () => ({ sessionKeyName: 'auth_web' }) },
      session: { get: (key: string) => (key === 'auth_web' ? identifier : undefined) },
    } as unknown as HttpContext
  }

  test('a sign-in is recent for ten minutes', async ({ assert }) => {
    const clock = sandbox.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
    const ctx = contextOf(await issueSession(persistedUser()))

    assert.isTrue(hasRecentSignIn(ctx))
    clock.tick((RECENT_SIGN_IN_SECONDS - 1) * 1000)
    assert.isTrue(hasRecentSignIn(ctx))
    clock.tick(1000)
    assert.isFalse(hasRecentSignIn(ctx))
  })

  test('no sign-in is recent without a valid session identifier', ({ assert }) => {
    assert.isFalse(hasRecentSignIn(contextOf(undefined)))
    assert.isFalse(hasRecentSignIn(contextOf('7')))
  })

  test('refuses a session that carries no version', async ({ assert }) => {
    const find = sandbox.stub(User, 'find').resolves(persistedUser())

    assert.isNull(await provider.findById(7))
    assert.isFalse(find.called)
  })

  test('issues version 0 for a user that was just inserted', async ({ assert }) => {
    const user = persistedUser({ session_version: undefined })

    assert.match(await issueSession(user), /^7\.0\.\d+$/)
  })
})

test.group('User session revocation', () => {
  test('changing a credential revokes the sessions', ({ assert }) => {
    const passwordChange = persistedUser()
    passwordChange.password = 'new-password'
    User.revokeSessionsOnCredentialChange(passwordChange)
    assert.equal(passwordChange.sessionVersion, 4)

    const mfaChange = persistedUser()
    mfaChange.mfaEnabled = true
    User.revokeSessionsOnCredentialChange(mfaChange)
    assert.equal(mfaChange.sessionVersion, 4)
  })

  test('other changes and explicit revocations are left alone', ({ assert }) => {
    const profileChange = persistedUser()
    profileChange.fullName = 'New Name'
    User.revokeSessionsOnCredentialChange(profileChange)
    assert.equal(profileChange.sessionVersion, 3)

    const explicit = persistedUser()
    explicit.password = null
    explicit.revokeSessions()
    User.revokeSessionsOnCredentialChange(explicit)
    assert.equal(explicit.sessionVersion, 4)
  })
})
