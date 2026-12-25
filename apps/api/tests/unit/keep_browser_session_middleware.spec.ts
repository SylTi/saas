import { test } from '@japa/runner'
import { EncryptionFactory } from '@adonisjs/core/factories/encryption'
import { HttpContextFactory, RequestFactory, ResponseFactory } from '@adonisjs/core/factories/http'
import type { HttpContext } from '@adonisjs/core/http'
import { SessionMiddlewareFactory } from '@adonisjs/session/factories'
import { csrfFactory } from '@adonisjs/shield/guards'
import KeepBrowserSessionMiddleware, {
  keepSessionUnlessSignedIn,
} from '#middleware/keep_browser_session_middleware'
import { PENDING_MFA_KEY } from '#utils/pending_mfa'

const EXEMPT_ROUTE = '/webhooks/provider'
const encryption = new EncryptionFactory().create()

interface Step {
  handler?: (ctx: HttpContext) => void | Promise<void>
  /** Middleware of the route, which runs after the global ones */
  routeMiddleware?: typeof keepSessionUnlessSignedIn
}

interface Answer {
  status: number
  /** Cookies of the response by name, as a browser would store them */
  cookies: Record<string, string>
}

/**
 * Send a request through the session middleware, the one under test and the CSRF guard, in
 * the order of start/kernel.ts. Like the router, it turns an exception into a response.
 */
async function send(
  method: string,
  options: Step & { url?: string; cookies?: Record<string, string>; csrfToken?: string } = {}
): Promise<Answer> {
  const url = options.url ?? '/account'
  const request = new RequestFactory().merge({ method, url, encryption }).create()
  request.request.headers = {
    cookie: Object.entries(options.cookies ?? {})
      .map(([name, value]) => `${name}=${value}`)
      .join('; '),
    ...(options.csrfToken ? { 'x-xsrf-token': options.csrfToken } : {}),
  }
  const response = new ResponseFactory()
    .merge({ req: request.request, res: request.response, encryption })
    .create()
  const ctx = new HttpContextFactory().merge({ request, response }).create()
  const guard: { user?: { id: number } } = {}
  Object.assign(ctx, { auth: { use: () => guard }, route: { pattern: url } })

  const session = await new SessionMiddlewareFactory().create()
  const keepBrowserSession = new KeepBrowserSessionMiddleware()
  const checkCsrf = csrfFactory(
    {
      enabled: true,
      enableXsrfCookie: true,
      methods: ['POST', 'PUT', 'PATCH', 'DELETE'],
      exceptRoutes: [EXEMPT_ROUTE],
    },
    encryption
  )

  const steps: Array<(next: () => Promise<void>) => Promise<unknown>> = [
    (next) => session.handle(ctx, next),
    (next) => keepBrowserSession.handle(ctx, next),
    async (next) => {
      await checkCsrf(ctx)
      await next()
    },
    (next) => (options.routeMiddleware ? options.routeMiddleware(ctx, next) : next()),
    async () => options.handler?.(ctx),
  ]
  const run = async (index: number): Promise<void> => {
    try {
      await steps[index](() => run(index + 1))
    } catch (error) {
      response.status((error as { status?: number }).status ?? 500)
    }
  }
  await run(0)

  const cookies = [response.getHeader('set-cookie') ?? []].flat().map((cookie) => {
    const [pair] = String(cookie).split(';')
    const separator = pair.indexOf('=')
    return [pair.slice(0, separator), pair.slice(separator + 1)]
  })
  return { status: response.getStatus(), cookies: Object.fromEntries(cookies) }
}

/** Same as the guard: login() sets the user, and leaves isAuthenticated as it was */
function signIn(ctx: HttpContext): void {
  Object.assign(ctx.auth.use('web'), { user: { id: 7 }, isAuthenticated: false })
}

function refuse(status: number): () => void {
  return () => {
    throw Object.assign(new Error('Refused'), { status })
  }
}

test.group('Keep browser session', () => {
  test('a form posted from another site leaves the session alone', async ({ assert }) => {
    // The browser keeps the SameSite=Lax cookies to itself, so the request carries none
    const answer = await send('POST')

    assert.equal(answer.status, 403)
    assert.deepEqual(answer.cookies, {})
  })

  for (const status of [400, 401, 422, 429, 500, 503]) {
    test(`a CSRF-exempt route refusing with ${status} sets no session`, async ({ assert }) => {
      const answer = await send('POST', { url: EXEMPT_ROUTE, handler: refuse(status) })

      assert.equal(answer.status, status)
      assert.deepEqual(answer.cookies, {})
    })
  }

  test('an accepted webhook sets no session', async ({ assert }) => {
    const answer = await send('POST', { url: EXEMPT_ROUTE })

    assert.equal(answer.status, 200)
    assert.deepEqual(answer.cookies, {})
  })

  test('other cookies of the response are kept', async ({ assert }) => {
    const answer = await send('POST', {
      url: EXEMPT_ROUTE,
      handler: (ctx) => {
        ctx.response.plainCookie('theme', 'dark')
      },
    })

    assert.sameMembers(Object.keys(answer.cookies), ['theme'])
  })

  test('a first visit gets a session whose CSRF token is accepted', async ({ assert }) => {
    // The 401 of /auth/me is where the web app gets its token
    const visit = await send('GET', { handler: refuse(401) })
    assert.sameMembers(Object.keys(visit.cookies), ['adonis_session', 'XSRF-TOKEN'])
    let isHandled = false

    const answer = await send('POST', {
      cookies: visit.cookies,
      csrfToken: visit.cookies['XSRF-TOKEN'],
      handler: () => {
        isHandled = true
      },
    })

    assert.isTrue(isHandled)
    assert.equal(answer.cookies['adonis_session'], visit.cookies['adonis_session'])
  })

  test('a refused request that has a session keeps the same one', async ({ assert }) => {
    const { cookies } = await send('GET')

    const answer = await send('POST', { cookies })

    assert.equal(answer.status, 403)
    assert.equal(answer.cookies['adonis_session'], cookies['adonis_session'])
  })

  test('an unreadable session cookie counts as none, and any visit replaces it', async ({
    assert,
  }) => {
    const cookies = { adonis_session: 'signed-with-another-key' }

    const refused = await send('POST', { cookies })
    const visit = await send('GET', { cookies })

    assert.equal(refused.status, 403)
    assert.deepEqual(refused.cookies, {})
    assert.sameMembers(Object.keys(visit.cookies), ['adonis_session', 'XSRF-TOKEN'])
  })

  test('signing out keeps answering with the session of the request', async ({ assert }) => {
    const { cookies } = await send('GET')

    const answer = await send('POST', {
      cookies,
      csrfToken: cookies['XSRF-TOKEN'],
      handler: (ctx) => ctx.session.forget('auth_web'),
    })

    assert.equal(answer.status, 200)
    assert.equal(answer.cookies['adonis_session'], cookies['adonis_session'])
  })

  test('a provider callback can store a session', async ({ assert }) => {
    const answer = await send('GET', {
      handler: (ctx) => {
        signIn(ctx)
        ctx.response.redirect('/')
      },
    })

    assert.property(answer.cookies, 'adonis_session')
  })

  for (const [name, handler] of [
    ['signs in', signIn],
    [
      'waits for a second factor',
      (ctx: HttpContext) => ctx.session.put(PENDING_MFA_KEY, { userId: 7 }),
    ],
  ] as const) {
    test(`a request without a session that ${name} gets one`, async ({ assert }) => {
      const answer = await send('POST', { url: EXEMPT_ROUTE, handler })

      assert.sameMembers(Object.keys(answer.cookies), ['adonis_session', 'XSRF-TOKEN'])
    })
  }

  test('a route can opt in whatever its method', async ({ assert }) => {
    const refused = await send('GET', {
      routeMiddleware: keepSessionUnlessSignedIn,
      handler: refuse(400),
    })
    const signedIn = await send('GET', {
      routeMiddleware: keepSessionUnlessSignedIn,
      handler: signIn,
    })

    assert.deepEqual(refused.cookies, {})
    assert.property(signedIn.cookies, 'adonis_session')
  })
})
