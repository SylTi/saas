import { paymentWebhooks } from '#constants/payment_webhooks'

/**
 * CSRF-exempt route patterns.
 *
 * Only for endpoints called by external systems that cannot send a CSRF token
 * and that authenticate the payload itself (e.g. a signature). Never exempt a
 * route that relies on the session cookie.
 *
 * Patterns are the ones AdonisJS exposes as `ctx.route.pattern`: full path with
 * group prefixes, leading slash, no trailing slash, params as `:name`.
 */

const registeredPatterns = new Set<string>()
const registeredRoutes = new Set<string>()

/**
 * Exempt one exact route pattern from CSRF validation, for every method, or only for
 * `method` when given.
 *
 * @returns Function that removes the exemption
 */
export function registerCsrfExemptRoute(pattern: string, method?: string): () => void {
  const entries = method ? registeredRoutes : registeredPatterns
  const key = method ? `${method.toUpperCase()} ${pattern}` : pattern
  entries.add(key)
  return () => {
    entries.delete(key)
  }
}

export function isCsrfExemptRoute(pattern: string | undefined, method?: string): boolean {
  if (!pattern) {
    return false
  }
  return (
    Object.hasOwn(paymentWebhooks, pattern) ||
    registeredPatterns.has(pattern) ||
    (method !== undefined && registeredRoutes.has(`${method.toUpperCase()} ${pattern}`))
  )
}
