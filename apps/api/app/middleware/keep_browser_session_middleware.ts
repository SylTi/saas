import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { getPendingMfa } from '#utils/pending_mfa'

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS']

/** Cookie in which Shield sends the CSRF token of the session */
const XSRF_COOKIE_PREFIX = 'XSRF-TOKEN='

/**
 * Leave the session cookies of the browser as they are, unless this request signs someone
 * in or starts the second step of a sign-in.
 *
 * Otherwise nothing the request wrote to the session is stored, flash messages included,
 * even when it came with a session.
 *
 * Runs on every request that could replace a session (see the class below). A route can
 * also use it directly, whatever its method, when other sites legitimately send browsers
 * to it: `router.post(...).use(keepSessionUnlessSignedIn)`, before its throttles.
 */
export async function keepSessionUnlessSignedIn(ctx: HttpContext, next: NextFn): Promise<void> {
  // The router turns exceptions into responses, so this resolves for refusals too
  await next()

  // Not `isAuthenticated`: the guard leaves it false after login()
  if (ctx.auth.use('web').user || getPendingMfa(ctx)) {
    return
  }

  // The session middleware commits after this one, whatever the response is
  ctx.session.commit = async (): Promise<void> => {}
  removeXsrfCookie(ctx.response)
}

/**
 * Remove the CSRF token of the session that is not stored
 */
function removeXsrfCookie(response: HttpContext['response']): void {
  const cookies = [response.getHeader('set-cookie') ?? []].flat().map(String)
  const others = cookies.filter((cookie) => !cookie.startsWith(XSRF_COOKIE_PREFIX))

  response.removeHeader('set-cookie')
  if (others.length > 0) {
    response.header('set-cookie', others)
  }
}

/**
 * Prevents other sites from signing a visitor out.
 *
 * Browsers do not send the SameSite=Lax session cookie with a form posted from another
 * site. Such a request gets a new session, and storing it, even with a refusal, would
 * replace the real one in the browser. A visitor without a session gets one, with its CSRF
 * token, from any GET request, on which browsers do send the cookie.
 *
 * Must run right after the session middleware, which commits when this one returns.
 */
export default class KeepBrowserSessionMiddleware {
  async handle(ctx: HttpContext, next: NextFn): Promise<void> {
    if (!ctx.session.fresh || SAFE_METHODS.includes(ctx.request.method())) {
      return next()
    }
    return keepSessionUnlessSignedIn(ctx, next)
  }
}
