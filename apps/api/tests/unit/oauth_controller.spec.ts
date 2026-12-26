import { test } from '@japa/runner'
import sinon from 'sinon'
import { hookRegistry } from '@saas/plugins-core'
import OAuthController from '#controllers/oauth_controller'
import User from '#models/user'
import OAuthAccount from '#models/oauth_account'
import { auditEventEmitter } from '#services/audit_event_emitter'
import { oauthProviders } from '#services/oauth_providers'
import { signInPolicy, SignInPolicyUnavailableError } from '#services/sign_in_policy'
import { PENDING_CHANGE_LIFETIME_MS, RECENT_SIGN_IN_SECONDS } from '#services/session_user_provider'
import { systemOps } from '#services/system_operation_service'
import { sessionIdentifier } from './helpers/session.js'

function createRedirectContext(options?: { provider?: string; callbackUrl?: string }) {
  const providerUrl = 'https://accounts.google.com/o/oauth2/auth?state=test-state'
  const response = {
    redirect: sinon.stub().returnsThis(),
    badRequest: sinon.stub().returnsThis(),
    notFound: sinon.stub().returnsThis(),
    getHeader: sinon.stub().withArgs('location').returns(providerUrl),
  }

  return {
    ally: {
      use: sinon.stub().returns({
        // The driver sends the redirect itself, after adding the state
        redirect: async () => {
          response.redirect(providerUrl)
        },
      }),
    },
    params: {
      provider: options?.provider ?? 'google',
    },
    request: {
      input: sinon.stub().callsFake((key: string) => {
        if (key === 'callbackUrl') {
          return options?.callbackUrl
        }
        return undefined
      }),
    },
    session: {
      get: sinon.stub().returns({}),
      put: sinon.stub(),
    },
    response,
  }
}

const providerUser = {
  id: 'provider-id',
  email: 'user@example.com',
  emailVerificationState: 'verified',
  name: 'User',
  avatarUrl: null,
  token: { token: 'access-token' },
}

function createCallbackContext(options?: {
  session?: Record<string, unknown>
  signedInUser?: User
  oauthUser?: Record<string, unknown>
}) {
  const sessionData: Record<string, unknown> = { ...options?.session }
  const guard = {
    user: options?.signedInUser,
    check: sinon.stub().resolves(options?.signedInUser !== undefined),
    login: sinon.stub().resolves(),
    logout: sinon.stub().resolves(),
  }
  const driver = {
    stateMisMatch: () => false,
    accessDenied: () => false,
    hasError: () => false,
    user: async () => ({ ...providerUser, ...options?.oauthUser }),
  }

  return {
    ally: {
      use: sinon.stub().returns(driver),
    },
    driver,
    auth: { use: () => guard },
    guard,
    params: { provider: 'google' },
    request: {
      input: (key: string): string | undefined => (key === 'state' ? 'test-state' : undefined),
      ip: () => '127.0.0.1',
      header: () => undefined,
    },
    sessionData,
    session: {
      get: (key: string) => sessionData[key],
      put: (key: string, value: unknown) => {
        sessionData[key] = value
      },
      forget: (key: string) => {
        delete sessionData[key]
      },
    },
    response: { redirect: sinon.stub(), clearCookie: sinon.stub() },
  }
}

/** A link request of user 7, signed in the given number of seconds ago */
function createLinkContext(sessionAge: number) {
  const ctx = createRedirectContext()
  ctx.session.get.withArgs('auth_web').returns(sessionIdentifier(sessionAge))
  return {
    ...ctx,
    auth: { user: createUser(false), use: () => ({ sessionKeyName: 'auth_web' }) },
  }
}

/** What the session holds for a link that user 7 started, with the time left to finish it */
function pendingLink(timeLeft = 1000): Record<string, { userId: number; expiresAt: number }> {
  return { 'test-state': { userId: 7, expiresAt: Date.now() + timeLeft } }
}

function createUser(mfaEnabled: boolean): User {
  const user = new User()
  user.id = 7
  user.mfaEnabled = mfaEnabled
  user.sessionVersion = 2
  return user
}

test.group('OAuthController', (group) => {
  const sandbox = sinon.createSandbox()
  let enabled: sinon.SinonStub

  group.each.setup(() => {
    enabled = sandbox.stub(oauthProviders, 'enabled').returns(['google', 'github'])
  })
  group.each.teardown(() => sandbox.restore())

  test('lists the enabled providers', async ({ assert }) => {
    enabled.returns(['github'])
    const response = { ok: sinon.stub() }

    await new OAuthController().providers({ response } as never)

    assert.isTrue(response.ok.calledOnceWithExactly({ data: ['github'] }))
  })

  test('refuses to start a sign-in with a provider that is not enabled', async ({ assert }) => {
    enabled.returns(['google'])
    const ctx = createRedirectContext({ provider: 'github' })

    await new OAuthController().redirect(ctx as never)

    assert.isTrue(ctx.response.notFound.calledOnce)
    assert.equal(ctx.response.notFound.firstCall.args[0].error, 'ProviderNotEnabled')
    assert.isFalse(ctx.ally.use.called)
    assert.isFalse(ctx.response.redirect.called)
  })

  test('refuses an unknown provider', async ({ assert }) => {
    const ctx = createRedirectContext({ provider: 'myspace' })

    await new OAuthController().redirect(ctx as never)

    assert.equal(ctx.response.badRequest.firstCall.args[0].error, 'InvalidProvider')
    assert.isFalse(ctx.ally.use.called)
  })

  test('stores valid callbackUrl in session keyed by OAuth state', async ({ assert }) => {
    const controller = new OAuthController()
    const ctx = createRedirectContext({ callbackUrl: '/dashboard?tab=billing' })

    await controller.redirect(ctx as never)

    assert.isTrue(ctx.response.redirect.calledOnce)
    assert.isTrue(ctx.session.put.calledOnce)
    const [sessionKey, callbacks] = ctx.session.put.firstCall.args as [
      string,
      Record<string, string>,
    ]
    assert.equal(sessionKey, 'oauth_callbacks')
    assert.equal(callbacks['test-state'], '/dashboard?tab=billing')
  })

  test('does not store oversized callbackUrl to prevent session bloat', async ({ assert }) => {
    const controller = new OAuthController()
    const oversized = `/${'a'.repeat(3000)}`
    const ctx = createRedirectContext({ callbackUrl: oversized })

    await controller.redirect(ctx as never)

    assert.isTrue(ctx.response.redirect.calledOnce)
    assert.isFalse(ctx.session.put.called)
  })

  for (const callbackUrl of [
    '/\t/evil.com',
    '/\n/evil.com',
    '/\r/evil.com',
    '/\u007f/evil.com',
    '//evil.com',
    '/\\evil.com',
    'https://evil.com',
    'evil',
  ]) {
    test(`does not store callbackUrl that can leave the application: ${JSON.stringify(callbackUrl)}`, async ({
      assert,
    }) => {
      const controller = new OAuthController()
      const ctx = createRedirectContext({ callbackUrl })

      await controller.redirect(ctx as never)

      assert.isTrue(ctx.response.redirect.calledOnce)
      assert.isFalse(ctx.session.put.called)
    })
  }

  test('limits pending callbackUrl entries to avoid oversized session payloads', async ({
    assert,
  }) => {
    const controller = new OAuthController()
    const existingCallbacks: Record<string, string> = {
      state1: '/dashboard',
      state2: '/profile',
      state3: '/billing',
    }
    const ctx = createRedirectContext({ callbackUrl: '/apps/notes' })
    ctx.session.get = sinon.stub().returns(existingCallbacks)

    await controller.redirect(ctx as never)

    assert.isTrue(ctx.session.put.calledOnce)
    const [, callbacks] = ctx.session.put.firstCall.args as [string, Record<string, string>]
    assert.isAtMost(Object.keys(callbacks).length, 3)
    assert.equal(callbacks['test-state'], '/apps/notes')
  })
})

test.group('OAuthController callback', (group) => {
  const sandbox = sinon.createSandbox()
  let controller: OAuthController
  let complete: sinon.SinonStub
  let transaction: sinon.SinonStub

  group.each.setup(() => {
    sandbox.stub(oauthProviders, 'enabled').returns(['google', 'github'])
    controller = new OAuthController()
    complete = sandbox.stub(controller['signIn'], 'complete').resolves()
    transaction = sandbox
      .stub(systemOps, 'withSystemContext')
      .callsFake((callback) => callback({} as never))
  })
  group.each.teardown(() => sandbox.restore())

  function stubSignedInUser(user: User, isNewUser = false): sinon.SinonStub {
    const stub: sinon.SinonStub = sandbox.stub(controller, 'findOrCreateUser' as never)
    return stub.resolves({ user, isNewUser })
  }

  async function rejectUser(): Promise<never> {
    throw new Error('Unreadable profile')
  }

  function denySignIn(): void {
    stubSignedInUser(createUser(false))
    sandbox.stub(signInPolicy, 'check').resolves({ error: 'Denied', message: 'No' })
  }

  function redirectedTo(ctx: ReturnType<typeof createCallbackContext>): URL {
    return new URL(ctx.response.redirect.firstCall.args[0] as string)
  }

  test('signs in a user without a second factor', async ({ assert }) => {
    const user = createUser(false)
    stubSignedInUser(user)
    const ctx = createCallbackContext()

    await controller.callback(ctx as never)

    assert.isTrue(complete.calledOnceWithExactly(ctx, user, 'google', false))
    assert.equal(redirectedTo(ctx).searchParams.get('success'), 'true')
  })

  test('opens no session before the second factor is verified', async ({ assert }) => {
    stubSignedInUser(createUser(true))
    const ctx = createCallbackContext({
      session: { oauth_callbacks: { 'test-state': '/apps/notes' } },
    })

    await controller.callback(ctx as never)

    assert.isFalse(complete.called)
    assert.isFalse(ctx.guard.login.called)
    assert.isTrue(ctx.guard.logout.calledOnce)
    assert.deepInclude(ctx.sessionData.pending_mfa as object, {
      userId: 7,
      sessionVersion: 2,
      method: 'google',
    })
    const url = redirectedTo(ctx)
    assert.equal(url.pathname, '/login')
    assert.equal(url.searchParams.get('mfaRequired'), 'true')
    assert.equal(url.searchParams.get('callbackUrl'), '/apps/notes')
  })

  test('does not sign in when the policy denies it', async ({ assert }) => {
    stubSignedInUser(createUser(false))
    sandbox.stub(signInPolicy, 'check').resolves({ error: 'Denied', message: 'No' })
    const ctx = createCallbackContext()

    await controller.callback(ctx as never)

    assert.isFalse(complete.called)
    assert.equal(redirectedTo(ctx).searchParams.get('error'), 'sign_in_denied')
  })

  for (const [code, name, setup] of [
    ['invalid_provider', 'an unknown provider', (ctx) => (ctx.params.provider = 'unknown')],
    ['session_expired', 'a state mismatch', (ctx) => (ctx.driver.stateMisMatch = () => true)],
    ['access_denied', 'a refusal by the user', (ctx) => (ctx.driver.accessDenied = () => true)],
    ['authentication_failed', 'a provider error', (ctx) => (ctx.driver.hasError = () => true)],
    ['authentication_failed', 'an unreadable profile', (ctx) => (ctx.driver.user = rejectUser)],
    ['sign_in_denied', 'a denial by the policy', denySignIn],
  ] as Array<[string, string, (ctx: ReturnType<typeof createCallbackContext>) => unknown]>) {
    test(`the login page gets the callbackUrl after ${name}`, async ({ assert }) => {
      const ctx = createCallbackContext({
        session: { oauth_callbacks: { 'test-state': '/apps/notes?id=1', 'other': '/other' } },
      })
      setup(ctx)

      await controller.callback(ctx as never)

      const url = redirectedTo(ctx)
      assert.equal(url.pathname, '/login')
      assert.equal(url.searchParams.get('error'), code)
      assert.equal(url.searchParams.get('callbackUrl'), '/apps/notes?id=1')
      assert.isFalse(complete.called)
    })
  }

  for (const state of ['unknown-state', 'constructor', '__proto__']) {
    test(`a failure with the state ${state} adds no callbackUrl`, async ({ assert }) => {
      const ctx = createCallbackContext({
        session: { oauth_callbacks: { 'test-state': '/apps/notes' } },
      })
      ctx.driver.stateMisMatch = () => true
      ctx.request.input = (key: string) => (key === 'state' ? state : undefined)

      await controller.callback(ctx as never)

      assert.deepEqual([...redirectedTo(ctx).searchParams.keys()], ['error'])
    })
  }

  test('a denied first sign-in is rolled back and not reported as a registration', async ({
    assert,
  }) => {
    stubSignedInUser(createUser(false), true)
    sandbox.stub(signInPolicy, 'check').resolves({ error: 'Denied', message: 'No' })
    const audit = sandbox.stub(auditEventEmitter, 'emit')
    const doAction = sandbox.stub(hookRegistry, 'doAction').resolves()

    await controller.callback(createCallbackContext() as never)

    // The transaction is rolled back when its callback rejects
    assert.isTrue(transaction.calledOnce)
    await assert.rejects(() => transaction.firstCall.returnValue)
    assert.isFalse(audit.called)
    assert.isFalse(doAction.called)
  })

  test('an allowed first sign-in is reported once its transaction is over', async ({ assert }) => {
    const user = createUser(false)
    user.currentTenantId = 3
    stubSignedInUser(user, true)
    sandbox.stub(signInPolicy, 'check').resolves(null)
    sandbox.stub(auditEventEmitter, 'emit')
    let isOpen = false
    transaction.callsFake(async (callback: (trx: unknown) => Promise<unknown>) => {
      isOpen = true
      const result = await callback({})
      isOpen = false
      return result
    })
    const reported: Array<[string, boolean]> = []
    sandbox.stub(hookRegistry, 'doAction').callsFake(async (hook: string) => {
      reported.push([hook, isOpen])
    })

    await controller.callback(createCallbackContext() as never)

    assert.deepEqual(reported, [
      ['team:created', false],
      ['auth:registered', false],
    ])
  })

  test('refuses with a server error when the policy cannot answer', async ({ assert }) => {
    stubSignedInUser(createUser(false))
    sandbox.stub(signInPolicy, 'check').rejects(new SignInPolicyUnavailableError())
    const ctx = createCallbackContext()

    const error = await controller.callback(ctx as never).catch((reason: unknown) => reason)

    assert.instanceOf(error, SignInPolicyUnavailableError)
    assert.isFalse(complete.called)
  })

  test('a callback of a provider that is not enabled signs nobody in', async ({ assert }) => {
    ;(oauthProviders.enabled as sinon.SinonStub).returns(['github'])
    const ctx = createCallbackContext()

    await controller.callback(ctx as never)

    assert.isFalse(ctx.ally.use.called)
    assert.isFalse(complete.called)
    const url = redirectedTo(ctx)
    assert.equal(url.pathname, '/login')
    assert.equal(url.searchParams.get('error'), 'invalid_provider')
  })

  test('link refuses a provider that is not enabled', async ({ assert }) => {
    ;(oauthProviders.enabled as sinon.SinonStub).returns(['github'])
    const ctx = createLinkContext(RECENT_SIGN_IN_SECONDS - 5)

    await controller.link(ctx as never)

    assert.equal(ctx.response.notFound.firstCall.args[0].error, 'ProviderNotEnabled')
    assert.isFalse(ctx.ally.use.called)
    assert.isFalse(ctx.session.put.called)
  })

  test('link stores the state for the signed-in user', async ({ assert }) => {
    sandbox.stub(OAuthAccount, 'query').returns({
      where: () => ({ where: () => ({ first: async () => null }) }),
    } as never)
    const ctx = createLinkContext(RECENT_SIGN_IN_SECONDS - 5)
    sandbox.useFakeTimers({ now: Date.now(), toFake: ['Date'] })

    await controller.link(ctx as never)

    assert.isTrue(
      ctx.session.put.calledOnceWithExactly('oauth_links', pendingLink(PENDING_CHANGE_LIFETIME_MS))
    )
  })

  test('link refuses a session that is not recent', async ({ assert }) => {
    sandbox.stub(OAuthAccount, 'query').returns({
      where: () => ({ where: () => ({ first: async () => null }) }),
    } as never)
    const ctx = createLinkContext(RECENT_SIGN_IN_SECONDS)

    await controller.link(ctx as never)

    assert.isFalse(ctx.session.put.called)
    assert.isTrue(ctx.response.redirect.calledOnce)
    const url = new URL(ctx.response.redirect.firstCall.args[0] as string)
    assert.equal(url.pathname, '/auth/callback')
    assert.equal(url.searchParams.get('error'), 'recent_sign_in_required')
  })

  test('links the provider account to the current user instead of signing in', async ({
    assert,
  }) => {
    const findOrCreateUser = stubSignedInUser(createUser(false))
    sandbox.stub(OAuthAccount, 'query').returns({
      where: () => ({ where: () => ({ first: async () => null }) }),
    } as never)
    const create = sandbox.stub(OAuthAccount, 'create').resolves(new OAuthAccount())
    const audit = sandbox.stub(auditEventEmitter, 'emit')
    const ctx = createCallbackContext({
      session: { oauth_links: pendingLink() },
      signedInUser: createUser(false),
    })

    await controller.callback(ctx as never)

    assert.deepEqual(create.firstCall.args[0], {
      userId: 7,
      provider: 'google',
      providerUserId: 'provider-id',
      email: 'user@example.com',
      name: 'User',
      avatarUrl: null,
      accessToken: 'access-token',
      refreshToken: null,
      tokenExpiresAt: null,
    })
    assert.isTrue(
      audit.calledOnceWith(
        sinon.match({ type: 'auth.provider.link', actor: { type: 'user', id: 7 } })
      )
    )
    assert.isFalse(findOrCreateUser.called)
    assert.isFalse(complete.called)
    assert.deepEqual(ctx.sessionData.oauth_links, {})
    assert.equal(redirectedTo(ctx).pathname, '/profile/settings')
  })

  test('a link flow never signs in when its user is signed out', async ({ assert }) => {
    const findOrCreateUser = stubSignedInUser(createUser(false))
    const create = sandbox.stub(OAuthAccount, 'create')
    const ctx = createCallbackContext({ session: { oauth_links: pendingLink() } })

    await controller.callback(ctx as never)

    assert.isFalse(create.called)
    assert.isFalse(findOrCreateUser.called)
    assert.isFalse(complete.called)
    assert.equal(redirectedTo(ctx).searchParams.get('error'), 'session_expired')
  })

  for (const [name, links] of [
    ['has expired', () => pendingLink(0)],
    ['was stored without an end date', () => ({ 'test-state': 7 })],
  ] as const) {
    test(`a link that ${name} is refused and never signs in`, async ({ assert }) => {
      const findOrCreateUser = stubSignedInUser(createUser(false))
      const create = sandbox.stub(OAuthAccount, 'create')
      const user = createUser(false)
      const signedIn = createCallbackContext({
        session: { oauth_links: links() },
        signedInUser: user,
      })
      const signedOut = createCallbackContext({ session: { oauth_links: links() } })
      const linkCallback = createCallbackContext({ session: { oauth_links: links() } })

      await controller.callback(signedIn as never)
      await controller.callback(signedOut as never)
      await controller.linkCallback({ ...linkCallback, auth: { user } } as never)

      assert.isFalse(create.called)
      assert.isFalse(findOrCreateUser.called)
      assert.isFalse(complete.called)
      for (const ctx of [signedIn, linkCallback]) {
        assert.equal(redirectedTo(ctx).pathname, '/auth/callback')
        assert.equal(redirectedTo(ctx).searchParams.get('error'), 'Failed to link account')
      }
      assert.equal(redirectedTo(signedOut).searchParams.get('error'), 'session_expired')
    })
  }

  test('the link callback refuses a state that link() did not start', async ({ assert }) => {
    const create = sandbox.stub(OAuthAccount, 'create')
    const user = createUser(false)
    // A sign-in flow has a valid state too
    const ctx = createCallbackContext({ session: { oauth_callbacks: { 'test-state': '/apps' } } })

    await controller.linkCallback({ ...ctx, auth: { user } } as never)

    assert.isFalse(create.called)
    const url = redirectedTo(ctx)
    assert.equal(url.pathname, '/auth/callback')
    assert.equal(url.searchParams.get('error'), 'Failed to link account')
  })

  test('the link callback accepts a state only once', async ({ assert }) => {
    sandbox.stub(OAuthAccount, 'query').returns({
      where: () => ({ where: () => ({ first: async () => null }) }),
    } as never)
    const create = sandbox.stub(OAuthAccount, 'create').resolves(new OAuthAccount())
    sandbox.stub(auditEventEmitter, 'emit')
    const user = createUser(false)
    const ctx = createCallbackContext({ session: { oauth_links: pendingLink() } })

    await controller.linkCallback({ ...ctx, auth: { user } } as never)
    await controller.linkCallback({ ...ctx, auth: { user } } as never)

    assert.isTrue(create.calledOnce)
    const [first, second] = ctx.response.redirect.args.map(([url]) => new URL(url as string))
    assert.equal(first.pathname, '/profile/settings')
    assert.equal(second.searchParams.get('error'), 'Failed to link account')
  })
})
