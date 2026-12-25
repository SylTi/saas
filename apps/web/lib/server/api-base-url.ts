/**
 * API base URL for server-side requests (proxy, Server Components, Server Actions).
 *
 * Session cookies are forwarded to this origin, so it is the single place that
 * decides which API origins are trusted. It must stay free of `next/headers` and
 * path aliases: `proxy.ts` and `next.config.ts` load it too.
 *
 * - PRODUCTION: `API_URL` is required and its origin must be listed below, or
 *   `TRUST_UNLISTED_API_ORIGINS=true` must be set (operator override).
 * - DEVELOPMENT: falls back to `NEXT_PUBLIC_API_URL`, then localhost:3333.
 */
const TRUSTED_API_ORIGINS = new Set([
  'http://localhost:3333',
  'http://127.0.0.1:3333',
  // Add the production origin here, e.g. 'https://app.yourdomain.com'.
  // Browsers must send the API's session cookie to the web host as well, so by
  // default both have to be served from the same public host.
])

let warnedUnlistedOrigin = false

/**
 * @throws Error if the URL is missing in production, malformed, or not trusted
 */
export function getApiBaseUrl(): string {
  const isProduction = process.env.NODE_ENV === 'production'
  const url = isProduction
    ? process.env.API_URL
    : (process.env.API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3333')

  if (!url) {
    throw new Error('API_URL environment variable is required in production')
  }

  let origin: string
  try {
    const parsed = new URL(url)
    origin = `${parsed.protocol}//${parsed.host}`
  } catch {
    throw new Error(`API_URL is not a valid URL: ${url}`)
  }

  if (isProduction && !TRUSTED_API_ORIGINS.has(origin)) {
    if (process.env.TRUST_UNLISTED_API_ORIGINS !== 'true') {
      throw new Error(
        `API_URL origin "${origin}" is not trusted. ` +
          'Add it to TRUSTED_API_ORIGINS or set TRUST_UNLISTED_API_ORIGINS=true.'
      )
    }

    if (!warnedUnlistedOrigin) {
      warnedUnlistedOrigin = true
      console.warn(
        `[api-base-url] API_URL origin "${origin}" is not in TRUSTED_API_ORIGINS. ` +
          'Proceeding because TRUST_UNLISTED_API_ORIGINS=true.'
      )
    }
  }

  return url
}
