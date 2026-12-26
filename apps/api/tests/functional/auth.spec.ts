import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import request from 'supertest'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'
import AuthToken from '#models/auth_token'
import EmailVerificationToken from '#models/email_verification_token'
import OAuthAccount from '#models/oauth_account'
import Tenant from '#models/tenant'
import TenantMembership from '#models/tenant_membership'
import OAuthController from '#controllers/oauth_controller'
import AuthService from '#services/auth_service'
import MailService from '#services/mail_service'
import { signInPolicy, SignInPolicyUnavailableError } from '#services/sign_in_policy'
import { authTokenService } from '#services/auth_tokens/auth_token_service'
import { systemOps } from '#services/system_operation_service'
import { TENANT_ROLES } from '#constants/roles'
import { truncateAllTables } from '../bootstrap.js'

const BASE_URL = `http://${process.env.HOST}:${process.env.PORT}`

function uniqueId(): string {
  return Date.now().toString(36) + Math.random().toString(36).substring(2, 8)
}

async function createUserAndLogin(
  email: string,
  password: string
): Promise<{ user: User; cookies: string[] }> {
  const user = await User.create({
    email,
    password,
    fullName: 'Test User',
    role: 'user',
    emailVerified: true,
    mfaEnabled: false,
  })

  const response = await request(BASE_URL)
    .post('/api/v1/auth/login')
    .send({ email, password })
    .set('Accept', 'application/json')

  if (response.status !== 200) {
    throw new Error(`Login failed: ${response.status}`)
  }

  const cookies = response.headers['set-cookie']
  return { user, cookies: Array.isArray(cookies) ? cookies : [] }
}

/** Give a user a linked provider, and an API token in a workspace they own */
async function addProviderAndApiToken(user: User): Promise<{ tenant: Tenant; tokenValue: string }> {
  await OAuthAccount.create({ userId: user.id, provider: 'github', providerUserId: 'creator' })
  const tenant = await Tenant.create({ name: 'T', slug: `t-${uniqueId()}`, ownerId: user.id })
  await TenantMembership.create({
    userId: user.id,
    tenantId: tenant.id,
    role: TENANT_ROLES.OWNER,
  })
  const { tokenValue } = await authTokenService.createToken({
    tenantId: tenant.id,
    userId: user.id,
    actorUserId: user.id,
    pluginId: 'notes',
    kind: 'integration',
    name: 'Token',
    scopes: ['read'],
  })
  return { tenant, tokenValue }
}

test.group('Auth API', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  test('register creates user', async ({ assert }) => {
    const id = uniqueId()
    const email = `register-${id}@example.com`

    const response = await request(BASE_URL)
      .post('/api/v1/auth/register')
      .send({
        email,
        password: 'password123',
        fullName: 'New User',
      })
      .expect(201)

    assert.exists(response.body.message)

    const user = await User.findBy('email', email)
    assert.exists(user)
    assert.equal(user!.email, email)
  })

  test('login succeeds with valid credentials', async ({ assert }) => {
    const id = uniqueId()
    const email = `login-${id}@example.com`

    await User.create({
      email,
      password: 'password123',
      role: 'user',
      emailVerified: true,
      mfaEnabled: false,
    })

    const response = await request(BASE_URL)
      .post('/api/v1/auth/login')
      .send({ email, password: 'password123' })
      .expect(200)

    assert.equal(response.body.data.email, email)
    assert.exists(response.headers['set-cookie'])
  })

  test('login fails with invalid credentials', async () => {
    const id = uniqueId()
    const email = `invalid-${id}@example.com`

    await User.create({
      email,
      password: 'password123',
      role: 'user',
      emailVerified: true,
      mfaEnabled: false,
    })

    await request(BASE_URL)
      .post('/api/v1/auth/login')
      .send({ email, password: 'wrongpassword' })
      .expect(401)
  })

  test('auth/me requires authentication', async () => {
    await request(BASE_URL).get('/api/v1/auth/me').expect(401)
  })

  test('auth/me returns current authenticated user', async ({ assert }) => {
    const id = uniqueId()
    const email = `me-${id}@example.com`
    const { user, cookies } = await createUserAndLogin(email, 'password123')

    const response = await request(BASE_URL)
      .get('/api/v1/auth/me')
      .set('Cookie', cookies)
      .expect(200)

    assert.equal(response.body.data.id, user.id)
    assert.equal(response.body.data.email, email)
    assert.isFalse(response.body.data.hasPlaceholderEmail)
  })

  test('profile update requires authentication', async () => {
    await request(BASE_URL)
      .put('/api/v1/auth/profile')
      .send({ fullName: 'Updated Name' })
      .expect(401)
  })

  test('profile update removes the name only when asked to', async ({ assert }) => {
    const { cookies } = await createUserAndLogin(`${uniqueId()}@example.com`, 'password123')
    const update = async (body: Record<string, unknown>): Promise<string | null> => {
      const response = await request(BASE_URL)
        .put('/api/v1/auth/profile')
        .set('Cookie', cookies)
        .send(body)
        .expect(200)
      return response.body.data.fullName
    }

    assert.equal(await update({ fullName: 'Ada' }), 'Ada')
    assert.equal(await update({ avatarUrl: null }), 'Ada')
    assert.isNull(await update({ fullName: '' }))
  })

  test('a page showing another account cannot act as the signed-in one', async ({ assert }) => {
    // A tab still shows the first account after the second signed in from another tab
    const { user: shown } = await createUserAndLogin(`${uniqueId()}@example.com`, 'password123')
    const { user: signedIn, cookies } = await createUserAndLogin(
      `${uniqueId()}@example.com`,
      'password123'
    )

    const refused = await request(BASE_URL)
      .put(`/api/v1/auth/profile?expectedUserId=${shown.id}`)
      .set('Cookie', cookies)
      .send({ fullName: 'Typed for the first account' })
      .expect(403)

    assert.equal(refused.body.error, 'AccountChanged')
    await signedIn.refresh()
    assert.equal(signedIn.fullName, 'Test User')

    await request(BASE_URL)
      .put(`/api/v1/auth/profile?expectedUserId=${signedIn.id}`)
      .set('Cookie', cookies)
      .send({ fullName: 'Ada' })
      .expect(200)
  })
})

test.group('Session revocation', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  async function assertSession(cookies: string[], status: 200 | 401): Promise<request.Response> {
    return request(BASE_URL).get('/api/v1/auth/me').set('Cookie', cookies).expect(status)
  }

  async function resetPassword(user: User): Promise<void> {
    const token = await new AuthService().createPasswordResetToken(user)
    await request(BASE_URL)
      .post('/api/v1/auth/reset-password')
      .send({ token, password: 'newpassword123', passwordConfirmation: 'newpassword123' })
      .expect(200)
  }

  async function isApiTokenValid(tenantId: number, tokenValue: string): Promise<boolean> {
    const result = await authTokenService.validateToken({
      pluginId: 'notes',
      kind: 'integration',
      tokenValue,
      expectedTenantId: tenantId,
    })
    return result.valid
  }

  test('password change ends the other sessions and keeps the current one', async ({ assert }) => {
    const { cookies } = await createUserAndLogin(`${uniqueId()}@example.com`, 'password123')

    const response = await request(BASE_URL)
      .put('/api/v1/auth/password')
      .set('Cookie', cookies)
      .send({
        currentPassword: 'password123',
        newPassword: 'newpassword123',
        newPasswordConfirmation: 'newpassword123',
      })
      .expect(200)

    const refused = await assertSession(cookies, 401)
    const cleared = (refused.headers['set-cookie'] as unknown as string[]).find((cookie) =>
      cookie.startsWith('user-info=')
    )
    assert.match(cleared ?? '', /Max-Age=-1|Expires=Thu, 01 Jan 1970/i)
    await assertSession(response.headers['set-cookie'] as unknown as string[], 200)
  })

  test('a session cannot set the first password of an account', async ({ assert, cleanup }) => {
    const { user, cookies } = await createUserAndLogin(`${uniqueId()}@example.com`, 'password123')
    // Not through the model, which would end the session
    await db.from('users').where('id', user.id).update({ password: null })

    const mail = sinon
      .stub(MailService.prototype, 'sendPasswordResetEmail')
      .resolves({ success: true })
    cleanup(() => mail.restore())

    const response = await request(BASE_URL)
      .put('/api/v1/auth/password')
      .set('Cookie', cookies)
      .send({
        currentPassword: 'anything',
        newPassword: 'newpassword123',
        newPasswordConfirmation: 'newpassword123',
      })
      .expect(409)

    assert.equal(response.body.error, 'PasswordNotSet')
    assert.isTrue(mail.calledOnceWith(user.email))
    await user.refresh()
    assert.isNull(user.password)
  })

  test('a first-password link that was not sent leaves the earlier one usable', async ({
    cleanup,
  }) => {
    const { user, cookies } = await createUserAndLogin(`${uniqueId()}@example.com`, 'password123')
    await db.from('users').where('id', user.id).update({ password: null })
    const token = await new AuthService().createPasswordResetToken(user)
    const mail = sinon
      .stub(MailService.prototype, 'sendPasswordResetEmail')
      .resolves({ success: false })
    cleanup(() => mail.restore())

    await request(BASE_URL)
      .put('/api/v1/auth/password')
      .set('Cookie', cookies)
      .send({
        currentPassword: 'anything',
        newPassword: 'newpassword123',
        newPasswordConfirmation: 'newpassword123',
      })
      .expect(503)

    await request(BASE_URL)
      .post('/api/v1/auth/reset-password')
      .send({ token, password: 'newpassword123', passwordConfirmation: 'newpassword123' })
      .expect(200)
  })

  test('password reset ends every session', async () => {
    const { user, cookies } = await createUserAndLogin(`${uniqueId()}@example.com`, 'password123')
    const token = await new AuthService().createPasswordResetToken(user)

    await request(BASE_URL)
      .post('/api/v1/auth/reset-password')
      .send({ token, password: 'newpassword123', passwordConfirmation: 'newpassword123' })
      .expect(200)

    await assertSession(cookies, 401)
  })

  test('password reset hands an unverified account over to the owner of the address', async ({
    assert,
  }) => {
    const { user, cookies } = await createUserAndLogin(`${uniqueId()}@example.com`, 'password123')
    user.emailVerified = false
    await user.save()
    const { tenant, tokenValue } = await addProviderAndApiToken(user)

    await resetPassword(user)

    await user.refresh()
    assert.isTrue(user.emailVerified)
    assert.lengthOf(await OAuthAccount.query().where('user_id', user.id), 0)
    assert.isFalse(await isApiTokenValid(tenant.id, tokenValue))
    await assertSession(cookies, 401)
    await request(BASE_URL)
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: 'newpassword123' })
      .expect(200)
  })

  test('password reset keeps the linked providers and API tokens of a verified account', async ({
    assert,
  }) => {
    const { user, cookies } = await createUserAndLogin(`${uniqueId()}@example.com`, 'password123')
    const { tenant, tokenValue } = await addProviderAndApiToken(user)

    await resetPassword(user)

    assert.lengthOf(await OAuthAccount.query().where('user_id', user.id), 1)
    assert.isTrue(await isApiTokenValid(tenant.id, tokenValue))
    await assertSession(cookies, 401)
  })

  test('the user-info cookie is not readable by scripts', async ({ assert }) => {
    const { cookies } = await createUserAndLogin(`${uniqueId()}@example.com`, 'password123')
    const userInfo = cookies.find((cookie) => cookie.startsWith('user-info='))

    assert.match(userInfo ?? '', /HttpOnly/i)
  })

  test('the session and user-info cookies are host-only', async ({ assert }) => {
    // A Domain attribute naming another host (e.g. localhost) makes the browser refuse the cookie
    // when the app is opened on 127.0.0.1; host-only cookies are shared across ports anyway.
    const { cookies } = await createUserAndLogin(`${uniqueId()}@example.com`, 'password123')

    for (const name of ['adonis-session=', 'user-info=']) {
      const cookie = cookies.find((value) => value.startsWith(name))
      assert.exists(cookie, name)
      assert.notMatch(cookie!, /;\s*domain=/i)
    }
  })
})

test.group('Registration', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })
  group.each.teardown(() => sinon.restore())

  test('leaves no user behind when the workspace cannot be created', async ({ assert }) => {
    const email = `${uniqueId()}@example.com`
    sinon.stub(Tenant, 'createWithMainApp').rejects(new Error('tenant insert failed'))

    await request(BASE_URL)
      .post('/api/v1/auth/register')
      .send({ email, password: 'password123' })
      .expect(500)

    assert.isNull(await User.findBy('email', email))
  })

  test('simultaneous registrations for one email both get the generic response', async ({
    assert,
  }) => {
    const email = `${uniqueId()}@example.com`
    const register = () =>
      request(BASE_URL).post('/api/v1/auth/register').send({ email, password: 'password123' })

    const responses = await Promise.all([register(), register()])

    assert.deepEqual(
      responses.map((response) => response.status),
      [201, 201]
    )
    assert.lengthOf(await User.query().where('email', email), 1)
  })
})

test.group('Email verification', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  async function createUnverifiedUser(): Promise<{
    user: User
    cookies: string[]
    token: string
  }> {
    const { user, cookies } = await createUserAndLogin(`${uniqueId()}@example.com`, 'password123')
    user.emailVerified = false
    await user.save()
    const token = await new AuthService().createEmailVerificationToken(user)
    return { user, cookies, token }
  }

  function openLink(token: string, cookies: string[] = []): request.Test {
    return request(BASE_URL).get(`/api/v1/auth/verify-email/${token}`).set('Cookie', cookies)
  }

  async function assertUnused(user: User, assert: Assert): Promise<void> {
    await user.refresh()
    assert.isFalse(user.emailVerified)
    assert.lengthOf(await EmailVerificationToken.query().where('user_id', user.id), 1)
  }

  test('requires a session, and keeps the token', async ({ assert }) => {
    const { user, token } = await createUnverifiedUser()

    await openLink(token).expect(401)

    await assertUnused(user, assert)
  })

  test('refuses the session of another user like an invalid token', async ({ assert }) => {
    const { user, cookies, token } = await createUnverifiedUser()
    const other = await createUserAndLogin(`${uniqueId()}@example.com`, 'password123')

    const refused = await openLink(token, other.cookies).expect(400)
    const invalid = await openLink('unknown', other.cookies).expect(400)

    assert.deepEqual(refused.body, invalid.body)
    await assertUnused(user, assert)
    await openLink(token, cookies).expect(200)
  })

  test('verifies the signed-in user once', async ({ assert }) => {
    const { user, cookies, token } = await createUnverifiedUser()

    await openLink(token, cookies).expect(200)

    await user.refresh()
    assert.isTrue(user.emailVerified)
    assert.exists(user.emailVerifiedAt)
    const again = await openLink(token, cookies).expect(400)
    assert.equal(again.body.error, 'InvalidToken')
  })

  test('a new link that was not sent leaves the earlier one usable', async ({ cleanup }) => {
    const { cookies, token } = await createUnverifiedUser()
    const mail = sinon
      .stub(MailService.prototype, 'sendVerificationEmail')
      .resolves({ success: false })
    cleanup(() => mail.restore())

    await request(BASE_URL)
      .post('/api/v1/auth/resend-verification')
      .set('Cookie', cookies)
      .expect(503)

    await openLink(token, cookies).expect(200)
  })

  test('refuses an expired token', async ({ assert }) => {
    const { user, cookies, token } = await createUnverifiedUser()
    const row = await EmailVerificationToken.findByOrFail('user_id', user.id)
    row.expiresAt = DateTime.now().minus({ minutes: 1 })
    await row.save()

    const response = await openLink(token, cookies).expect(400)

    assert.equal(response.body.error, 'InvalidToken')
    await user.refresh()
    assert.isFalse(user.emailVerified)
  })
})

test.group('Session cookies', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  // CSRF checks are off in the test environment. The refusal of a cross-site form post is
  // covered by tests/unit/keep_browser_session_middleware.spec.ts.
  for (const [name, path] of [
    ['a refused sign-in', '/api/v1/auth/login'],
    ['a refused webhook', '/api/v1/webhooks/stripe'],
    ['a protected route', '/api/v1/auth/logout'],
  ]) {
    test(`${name} sets no session cookie on a request without one`, async ({ assert }) => {
      const response = await request(BASE_URL)
        .post(path)
        .type('form')
        .send({ email: 'nobody@example.com', password: 'wrongpassword' })

      assert.isAtLeast(response.status, 400)
      assert.isUndefined(response.headers['set-cookie'])
    })
  }

  test('a first visit gets a session cookie', async ({ assert }) => {
    const response = await request(BASE_URL).get('/api/v1/auth/me').expect(401)

    assert.match(String(response.headers['set-cookie']), /adonis-session=/)
  })

  test('signing out ends the session', async () => {
    const { cookies } = await createUserAndLogin(`${uniqueId()}@example.com`, 'password123')

    const response = await request(BASE_URL)
      .post('/api/v1/auth/logout')
      .set('Cookie', cookies)
      .expect(200)

    const signedOut = response.headers['set-cookie'] as unknown as string[]
    await request(BASE_URL).get('/api/v1/auth/me').set('Cookie', signedOut).expect(401)
  })
})

test.group('OAuth sign-in policy', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })
  group.each.teardown(() => sinon.restore())

  function signIn(email: string): Promise<{ user: User; isNewUser: boolean }> {
    return new OAuthController()['resolveAllowedUser'](
      {
        id: `google-${uniqueId()}`,
        email,
        emailVerificationState: 'verified',
        name: 'Owner',
        avatarUrl: null,
        token: { token: 'access-token' },
      },
      'google'
    )
  }

  function deny(): void {
    sinon.stub(signInPolicy, 'check').resolves({ error: 'Denied', message: 'No' })
  }

  test('a denied first sign-in leaves no account, workspace or link', async ({ assert }) => {
    deny()

    await assert.rejects(() => signIn(`${uniqueId()}@example.com`))

    assert.lengthOf(await User.all(), 0)
    assert.lengthOf(await OAuthAccount.all(), 0)
    await systemOps.withSystemContext(async (trx) => {
      assert.lengthOf(await Tenant.query({ client: trx }), 0)
      assert.lengthOf(await TenantMembership.query({ client: trx }), 0)
    })
  })

  test('a denied sign-in neither links nor takes over an existing account', async ({ assert }) => {
    const email = `${uniqueId()}@example.com`
    const { user, cookies } = await createUserAndLogin(email, 'password123')
    user.emailVerified = false
    await user.save()
    deny()

    await assert.rejects(() => signIn(email))

    assert.lengthOf(await OAuthAccount.all(), 0)
    await user.refresh()
    assert.isFalse(user.emailVerified)
    assert.isNotNull(user.password)
    await request(BASE_URL).get('/api/v1/auth/me').set('Cookie', cookies).expect(200)
  })

  test('a policy that cannot answer leaves nothing either', async ({ assert }) => {
    sinon.stub(signInPolicy, 'check').rejects(new SignInPolicyUnavailableError())

    await assert.rejects(() => signIn(`${uniqueId()}@example.com`))

    assert.lengthOf(await User.all(), 0)
  })

  test('the policy sees the account that is being created', async ({ assert }) => {
    let membershipCount = 0
    sinon.stub(signInPolicy, 'check').callsFake(async ({ user }) => {
      membershipCount = await systemOps.withSystemContext(async (trx) => {
        const memberships = await TenantMembership.query({ client: trx }).where('userId', user.id)
        return memberships.length
      })
      return null
    })

    const { user, isNewUser } = await signIn(`${uniqueId()}@example.com`)

    assert.isTrue(isNewUser)
    assert.equal(membershipCount, 1)
    assert.lengthOf(await OAuthAccount.query().where('user_id', user.id), 1)
  })
})

test.group('OAuth account matching', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  function signInWithGoogle(
    email: string,
    emailVerificationState: 'verified' | 'unverified'
  ): Promise<{ user: User; isNewUser: boolean }> {
    return new OAuthController()['findOrCreateUser'](
      {
        id: `google-${uniqueId()}`,
        email,
        emailVerificationState,
        name: 'Owner',
        avatarUrl: null,
        token: { token: 'access-token' },
      },
      'google'
    )
  }

  test('taking over an unverified account disables what its creator set up', async ({ assert }) => {
    const email = `${uniqueId()}@example.com`
    const { user, cookies } = await createUserAndLogin(email, 'password123')
    user.emailVerified = false
    await user.save()
    const { tenant } = await addProviderAndApiToken(user)

    const result = await signInWithGoogle(email, 'verified')

    assert.equal(result.user.id, user.id)
    await user.refresh()
    assert.isTrue(user.emailVerified)
    assert.isNull(user.password)
    const accounts = await OAuthAccount.query().where('user_id', user.id)
    assert.deepEqual(
      accounts.map((account) => account.provider),
      ['google']
    )
    const tokens = await systemOps.withTenantContext(tenant.id, (trx) =>
      AuthToken.query({ client: trx }).where('user_id', user.id)
    )
    assert.lengthOf(tokens, 0)
    await request(BASE_URL).get('/api/v1/auth/me').set('Cookie', cookies).expect(401)
    await request(BASE_URL)
      .post('/api/v1/auth/login')
      .send({ email, password: 'password123' })
      .expect(401)
  })

  test('linking to a verified account keeps its password and sessions', async ({ assert }) => {
    const email = `${uniqueId()}@example.com`
    const { user, cookies } = await createUserAndLogin(email, 'password123')

    const result = await signInWithGoogle(email.toUpperCase(), 'verified')

    assert.equal(result.user.id, user.id)
    await request(BASE_URL).get('/api/v1/auth/me').set('Cookie', cookies).expect(200)
    await request(BASE_URL)
      .post('/api/v1/auth/login')
      .send({ email, password: 'password123' })
      .expect(200)
  })

  test('an unverified provider email neither matches nor reserves an address', async ({
    assert,
  }) => {
    const email = `${uniqueId()}@example.com`
    const { user } = await createUserAndLogin(email, 'password123')

    const result = await signInWithGoogle(email, 'unverified')

    assert.isTrue(result.isNewUser)
    assert.notEqual(result.user.id, user.id)
    assert.match(result.user.email, /@oauth\.local$/)
    assert.isFalse(result.user.emailVerified)
  })
})
