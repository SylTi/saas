const authCookieNames = new Set([
  process.env.AUTH_SESSION_COOKIE_NAME ?? 'adonis-session',
  'session',
  'user-info',
  '__session',
  'auth_token',
  'refresh_token',
])

const legacySessionId = /^[a-z0-9]{15,}$/i
const uuidSessionId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i

/**
 * Adonis stores encrypted session data in a cookie named after the session ID.
 * Session 8 uses UUIDs and existing sessions can still have alphanumeric IDs.
 */
export function buildAuthCookieHeader(cookies: Array<{ name: string; value: string }>): string | null {
  const authCookies = cookies.filter(({ name }) =>
    authCookieNames.has(name) || legacySessionId.test(name) || uuidSessionId.test(name)
  )

  if (authCookies.length === 0) {
    return null
  }

  return authCookies.map(({ name, value }) => `${name}=${value}`).join('; ')
}
