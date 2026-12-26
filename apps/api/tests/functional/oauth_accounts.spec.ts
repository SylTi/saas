import { test } from '@japa/runner'
import request from 'supertest'
import sinon from 'sinon'
import { AllyManager } from '@adonisjs/ally'
import OAuthAccount, { type OAuthProvider } from '#models/oauth_account'
import type User from '#models/user'
import { AUDIT_EVENT_TYPES } from '#constants/audit_events'
import env from '#start/env'
import { AuditContext } from '#services/audit_context'
import { oauthProviders, type SupportedOAuthProvider } from '#services/oauth_providers'
import { PENDING_CHANGE_LIFETIME_MS, RECENT_SIGN_IN_SECONDS } from '#services/session_user_provider'
import { truncateAllTables } from '../bootstrap.js'
import {
  adminDb,
  BASE_URL,
  createUser,
  loginAndGetCookie,
} from './helpers/plugin_purchase_fixtures.js'

const OAUTH_URL = '/api/v1/auth/oauth'

type Browser = ReturnType<typeof request.agent>

/** Only the request to the provider is replaced: the driver still checks state and errors */
function stubProviderUser(id: string): void {
  const use = AllyManager.prototype.use as (this: unknown, provider: string) => object
  const stub: sinon.SinonStub = sinon.stub(AllyManager.prototype, 'use')
  stub.callsFake(function (this: unknown, provider: string) {
    return Object.assign(use.call(this, provider), {
      user: async () => ({
        id,
        email: 'provider@example.com',
        emailVerificationState: 'verified',
        name: 'Provider Name',
        avatarUrl: null,
        token: { token: 'provider-access-token' },
      }),
    })
  })
}

function enableProviders(...providers: SupportedOAuthProvider[]): void {
  sinon.stub(oauthProviders, 'enabled').returns(providers)
}

async function signIn(browser: Browser, user: User): Promise<void> {
  await browser
    .post('/api/v1/auth/login')
    .send({ email: user.email, password: 'password123' })
    .expect(200)
}

/** Start a link and return the state that the provider sends back */
async function startLink(browser: Browser): Promise<string> {
  const response = await browser.get(`${OAUTH_URL}/google/link`).expect(302)
  return new URL(response.headers.location).searchParams.get('state') ?? ''
}

async function finishLink(
  browser: Browser,
  path: string,
  query: Record<string, string>
): Promise<URL> {
  const response = await browser.get(`${OAUTH_URL}/google/${path}`).query(query).expect(302)
  return new URL(response.headers.location)
}

function linkAccount(user: User, provider: OAuthProvider, id: string): Promise<OAuthAccount> {
  return OAuthAccount.create({ userId: user.id, provider, providerUserId: id })
}

/** Every link, as `user:provider:provider user id` */
async function links(): Promise<string[]> {
  const accounts = await OAuthAccount.query().orderBy('id')
  return accounts.map((one) => `${one.userId}:${one.provider}:${one.providerUserId}`)
}

// Providers return to the callback they were configured with, so both addresses finish a link
for (const path of ['link/callback', 'callback']) {
  test.group(`Linking a provider - ${path}`, (group) => {
    group.each.setup(async () => {
      await truncateAllTables()
      enableProviders('google', 'github')
      stubProviderUser('google-1')
    })
    group.each.teardown(() => sinon.restore())

    test('links the provider account to the signed-in user', async ({ assert }) => {
      const user = await createUser()
      const browser = request.agent(BASE_URL)
      await signIn(browser, user)
      const audit = sinon.spy(AuditContext.prototype, 'emitWithActor')

      const state = await startLink(browser)
      const url = await finishLink(browser, path, { state, code: 'code' })

      assert.equal(url.pathname, '/profile/settings')
      assert.equal(url.search, '?success=true&provider=google')
      assert.deepEqual(await links(), [`${user.id}:google:google-1`])
      const row = await adminDb().from('oauth_accounts').firstOrFail()
      assert.equal(row.email, 'provider@example.com')
      assert.notInclude(row.access_token, 'provider-access-token')
      assert.isTrue(audit.calledOnceWith(AUDIT_EVENT_TYPES.AUTH_PROVIDER_LINK))
      const me = await browser.get('/api/v1/auth/me').expect(200)
      assert.equal(me.body.data.id, user.id)
    })

    test('refuses a provider account that belongs to another user', async ({ assert }) => {
      const owner = await createUser()
      await linkAccount(owner, 'google', 'google-1')
      const user = await createUser()
      const browser = request.agent(BASE_URL)
      await signIn(browser, user)

      const state = await startLink(browser)
      const url = await finishLink(browser, path, { state, code: 'code' })

      assert.equal(url.pathname, '/auth/callback')
      assert.equal(url.searchParams.get('error'), 'This account is already linked to another user')
      assert.deepEqual(await links(), [`${owner.id}:google:google-1`])
      // Neither linked nor signed in as the owner of the provider account
      const me = await browser.get('/api/v1/auth/me').expect(200)
      assert.equal(me.body.data.id, user.id)
    })

    test('keeps the account of this provider that was linked in the meantime', async ({
      assert,
    }) => {
      const user = await createUser()
      const browser = request.agent(BASE_URL)
      await signIn(browser, user)

      const state = await startLink(browser)
      await linkAccount(user, 'google', 'google-2')
      const url = await finishLink(browser, path, { state, code: 'code' })

      assert.equal(url.searchParams.get('error'), 'Failed to link account')
      assert.deepEqual(await links(), [`${user.id}:google:google-2`])
    })

    test('links nothing when the user refused at the provider', async ({ assert }) => {
      const browser = request.agent(BASE_URL)
      await signIn(browser, await createUser())

      const state = await startLink(browser)
      const url = await finishLink(browser, path, { state, error: 'access_denied' })

      assert.equal(url.searchParams.get('error'), 'Failed to link account')
      assert.deepEqual(await links(), [])
    })

    test('links nothing for a state that this browser did not start', async ({ assert }) => {
      const browser = request.agent(BASE_URL)
      await signIn(browser, await createUser())
      await startLink(browser)

      const url = await finishLink(browser, path, { state: 'forged', code: 'code' })

      assert.isTrue(url.searchParams.has('error'))
      assert.deepEqual(await links(), [])
    })

    test('links nothing when the link was started too long ago', async ({ assert }) => {
      const user = await createUser()
      const browser = request.agent(BASE_URL)
      const clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
      await signIn(browser, user)
      const state = await startLink(browser)
      clock.tick(PENDING_CHANGE_LIFETIME_MS)

      const url = await finishLink(browser, path, { state, code: 'code' })

      assert.equal(url.pathname, '/auth/callback')
      assert.equal(url.searchParams.get('error'), 'Failed to link account')
      assert.deepEqual(await links(), [])
      const me = await browser.get('/api/v1/auth/me').expect(200)
      assert.equal(me.body.data.id, user.id)
    })

    test('links nothing to a user who did not start the link', async ({ assert }) => {
      const browser = request.agent(BASE_URL)
      await signIn(browser, await createUser())
      const state = await startLink(browser)
      await signIn(browser, await createUser())

      const url = await finishLink(browser, path, { state, code: 'code' })

      assert.deepEqual(await links(), [])
      assert.isTrue(url.searchParams.has('error'))
    })
  })
}

test.group('Starting a link', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
    enableProviders('google', 'github')
  })
  group.each.teardown(() => sinon.restore())

  test('needs a recent sign-in, which signing in again gives', async ({ assert }) => {
    const user = await createUser()
    const browser = request.agent(BASE_URL)
    const clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
    await signIn(browser, user)
    clock.tick(RECENT_SIGN_IN_SECONDS * 1000)

    const refused = await browser.get(`${OAUTH_URL}/google/link`).expect(302)

    const url = new URL(refused.headers.location)
    assert.equal(url.pathname, '/auth/callback')
    assert.equal(url.search, '?error=recent_sign_in_required')
    await browser.get('/api/v1/auth/me').expect(200)

    await signIn(browser, user)
    assert.isNotEmpty(await startLink(browser))
  })

  test('refuses a provider that is not enabled', async ({ assert }) => {
    ;(oauthProviders.enabled as sinon.SinonStub).returns(['github'])
    const browser = request.agent(BASE_URL)
    await signIn(browser, await createUser())

    const response = await browser
      .get(`${OAUTH_URL}/google/link`)
      .set('Accept', 'application/json')
      .expect(404)

    assert.equal(response.body.error, 'ProviderNotEnabled')
  })
})

test.group('Enabled providers', (group) => {
  group.each.teardown(() => sinon.restore())

  /** Only the credentials of the given variables are set */
  function setCredentials(values: Record<string, string>): void {
    const stub: sinon.SinonStub = sinon.stub(env, 'get')
    stub.callThrough()
    for (const key of [
      'GOOGLE_CLIENT_ID',
      'GOOGLE_CLIENT_SECRET',
      'GITHUB_CLIENT_ID',
      'GITHUB_CLIENT_SECRET',
    ]) {
      stub.withArgs(key).returns(values[key] ?? '')
    }
  }

  test('lists the providers with credentials, without a session', async ({ assert }) => {
    setCredentials({ GITHUB_CLIENT_ID: 'github-id', GITHUB_CLIENT_SECRET: 'github-secret' })

    const response = await request(BASE_URL).get(`${OAUTH_URL}/providers`).expect(200)

    assert.deepEqual(response.body, { data: ['github'] })
  })

  test('lists nothing when no provider has credentials', async ({ assert }) => {
    setCredentials({ GOOGLE_CLIENT_ID: 'google-id' })

    const response = await request(BASE_URL).get(`${OAUTH_URL}/providers`).expect(200)

    assert.deepEqual(response.body, { data: [] })
  })

  test('refuses to start a sign-in with a provider without credentials', async ({ assert }) => {
    setCredentials({ GITHUB_CLIENT_ID: 'github-id', GITHUB_CLIENT_SECRET: 'github-secret' })

    const response = await request(BASE_URL)
      .get(`${OAUTH_URL}/google/redirect`)
      .set('Accept', 'application/json')
      .expect(404)

    assert.equal(response.body.error, 'ProviderNotEnabled')
    assert.isUndefined(response.headers.location)
  })
})

test.group('OAuth link callback', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  test('needs a session', async ({ assert }) => {
    await request(BASE_URL)
      .get(`${OAUTH_URL}/google/link/callback`)
      .query({ state: 'state', code: 'code' })
      .set('Accept', 'application/json')
      .expect(401)

    assert.deepEqual(await links(), [])
  })

  test('refuses an unknown provider', async ({ assert }) => {
    const browser = request.agent(BASE_URL)
    await signIn(browser, await createUser())

    const response = await browser.get(`${OAUTH_URL}/myspace/link/callback`).expect(302)

    const url = new URL(response.headers.location)
    assert.equal(url.searchParams.get('error'), 'Invalid OAuth provider')
  })
})

test.group('Unlinking a provider', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
    enableProviders('google', 'github')
  })
  group.each.teardown(() => sinon.restore())

  function unlink(provider: string, cookies: string[]): request.Test {
    return request(BASE_URL)
      .delete(`${OAUTH_URL}/${provider}/unlink`)
      .set('Accept', 'application/json')
      .set('Cookie', cookies)
  }

  async function createPasswordlessUser(): Promise<{ user: User; cookies: string[] }> {
    const user = await createUser()
    const cookies = await loginAndGetCookie(user.email)
    // Not through the model, which would end the session
    await adminDb().from('users').where('id', user.id).update({ password: null })
    return { user, cookies }
  }

  test('removes only this provider of the signed-in user', async ({ assert }) => {
    const user = await createUser()
    const other = await createUser()
    await linkAccount(user, 'google', 'google-1')
    await linkAccount(user, 'github', 'github-1')
    await linkAccount(other, 'google', 'google-2')
    const cookies = await loginAndGetCookie(user.email)
    const audit = sinon.spy(AuditContext.prototype, 'emitWithActor')

    await unlink('google', cookies).expect(200)

    assert.deepEqual(await links(), [`${user.id}:github:github-1`, `${other.id}:google:google-2`])
    assert.isTrue(audit.calledOnceWith(AUDIT_EVENT_TYPES.AUTH_PROVIDER_UNLINK))
  })

  test('a user with a password can remove their only provider', async ({ assert }) => {
    const user = await createUser()
    await linkAccount(user, 'google', 'google-1')

    await unlink('google', await loginAndGetCookie(user.email)).expect(200)

    assert.deepEqual(await links(), [])
  })

  test('a user without a password keeps their last provider', async ({ assert }) => {
    const { user, cookies } = await createPasswordlessUser()
    await linkAccount(user, 'google', 'google-1')
    await linkAccount(user, 'github', 'github-1')

    await unlink('google', cookies).expect(200)
    const response = await unlink('github', cookies).expect(400)

    assert.equal(response.body.error, 'CannotUnlink')
    assert.deepEqual(await links(), [`${user.id}:github:github-1`])
  })

  test('simultaneous requests cannot remove both providers of a user without a password', async ({
    assert,
  }) => {
    const { user, cookies } = await createPasswordlessUser()
    await linkAccount(user, 'google', 'google-1')
    await linkAccount(user, 'github', 'github-1')

    // Each request waits here for the other one, unless a lock keeps the other one out
    const remove = OAuthAccount.prototype.delete
    let arrived = 0
    sinon.stub(OAuthAccount.prototype, 'delete').callsFake(async function (this: OAuthAccount) {
      arrived++
      for (let waited = 0; arrived < 2 && waited < 500; waited += 10) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      return remove.call(this)
    })

    const responses = await Promise.all([unlink('google', cookies), unlink('github', cookies)])

    assert.lengthOf(await links(), 1)
    assert.sameMembers(
      responses.map(({ status }) => status),
      [200, 400]
    )
  })

  test('removes a provider that is no longer enabled', async ({ assert }) => {
    ;(oauthProviders.enabled as sinon.SinonStub).returns(['google'])
    const { user, cookies } = await createPasswordlessUser()
    await linkAccount(user, 'google', 'google-1')
    await linkAccount(user, 'github', 'github-1')

    await unlink('github', cookies).expect(200)

    assert.deepEqual(await links(), [`${user.id}:google:google-1`])
  })

  test('a user without a password keeps their last enabled provider', async ({ assert }) => {
    ;(oauthProviders.enabled as sinon.SinonStub).returns(['google'])
    const { user, cookies } = await createPasswordlessUser()
    await linkAccount(user, 'google', 'google-1')
    await linkAccount(user, 'github', 'github-1')

    const response = await unlink('google', cookies).expect(400)

    assert.equal(response.body.error, 'CannotUnlink')
    assert.lengthOf(await links(), 2)
  })

  test('answers the same when the provider was not linked', async ({ assert }) => {
    const user = await createUser()
    const other = await createUser()
    await linkAccount(other, 'google', 'google-2')
    const audit = sinon.spy(AuditContext.prototype, 'emitWithActor')
    const cookies = await loginAndGetCookie(user.email)
    audit.resetHistory()

    await unlink('google', cookies).expect(200)

    assert.deepEqual(await links(), [`${other.id}:google:google-2`])
    assert.isFalse(audit.called)
  })

  test('refuses an unknown provider', async ({ assert }) => {
    const user = await createUser()

    const response = await unlink('myspace', await loginAndGetCookie(user.email)).expect(400)

    assert.equal(response.body.error, 'InvalidProvider')
  })

  test('needs a session', async ({ assert }) => {
    const user = await createUser()
    await linkAccount(user, 'google', 'google-1')

    await unlink('google', []).expect(401)

    assert.lengthOf(await links(), 1)
  })
})
