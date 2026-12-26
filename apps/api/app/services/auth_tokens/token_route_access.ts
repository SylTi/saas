import type { PluginAuthTokenRoute, PluginRequestAuthToken } from '@saas/plugins-core'

/**
 * Credentials of an auth token request: `Authorization: Bearer <token>`, or Basic with the token
 * as password. On a route behind `auth()` such a request is authenticated by the token only,
 * never by the session.
 */
const TOKEN_SCHEME = /^(bearer|basic) /i

export function isTokenAuthorization(header: string | null | undefined): boolean {
  return TOKEN_SCHEME.test(header ?? '')
}

/**
 * The token of a token request, or null when the credentials cannot carry one.
 */
export function readTokenAuthorization(
  header: string | null | undefined
): { scheme: 'bearer' | 'basic'; token: string } | null {
  const match = TOKEN_SCHEME.exec(header ?? '')
  if (!match) {
    return null
  }
  const value = header!.slice(match[0].length).trim()
  if (match[1].toLowerCase() === 'bearer') {
    return { scheme: 'bearer', token: value }
  }

  const decoded = Buffer.from(value, 'base64').toString('utf8')
  const separator = decoded.indexOf(':')
  return separator === -1 ? null : { scheme: 'basic', token: decoded.slice(separator + 1) }
}

export const tokenRequired = {
  error: 'Unauthorized',
  message: 'A valid API token is required',
} as const

const refusals = {
  TokenRouteDenied: 'This token cannot call this route',
  TokenScopeMissing: 'This token lacks the scope this route needs',
  TokenTenantMismatch: "This route names a tenant other than the token's",
}

export type TokenRouteRefusal = { error: keyof typeof refusals; message: string }

/**
 * Whether a token may call a route: the route must be one its kind declares, the token must
 * hold the scope of that route, and a tenant parameter must name the token's tenant.
 *
 * @returns null when allowed, else the 403 body
 */
export function authorizeTokenRoute(
  token: PluginRequestAuthToken,
  routes: readonly PluginAuthTokenRoute[],
  method: string,
  pattern: string | undefined,
  params: Record<string, unknown>
): TokenRouteRefusal | null {
  const verb = method.toUpperCase()
  const route = routes.find((entry) => entry.method === verb && entry.pattern === pattern)
  const refuse = (error: keyof typeof refusals): TokenRouteRefusal => ({
    error,
    message: refusals[error],
  })

  if (!route) {
    return refuse('TokenRouteDenied')
  }
  if (route.scope !== null && !token.scopes.includes(route.scope)) {
    return refuse('TokenScopeMissing')
  }
  if (route.tenantParam && String(params[route.tenantParam]) !== String(token.tenantId)) {
    return refuse('TokenTenantMismatch')
  }
  return null
}
