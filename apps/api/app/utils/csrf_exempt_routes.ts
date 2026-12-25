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

/**
 * Exempt one exact route pattern from CSRF validation.
 *
 * @returns Function that removes the exemption
 */
export function registerCsrfExemptRoute(pattern: string): () => void {
  registeredPatterns.add(pattern)
  return () => {
    registeredPatterns.delete(pattern)
  }
}

export function isCsrfExemptRoute(pattern: string | undefined): boolean {
  if (!pattern) {
    return false
  }
  return Object.hasOwn(paymentWebhooks, pattern) || registeredPatterns.has(pattern)
}
