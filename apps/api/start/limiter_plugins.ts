/*
|--------------------------------------------------------------------------
| Plugin Rate Limiter Definitions
|--------------------------------------------------------------------------
|
| Applied to every plugin route by the routes registrar. The keys are separate
| from the core limiters so plugin traffic cannot exhaust the core API quota.
|
| Rate limiting is relaxed in test environment to avoid flaky tests.
|
*/

import { defineThrottle } from '#start/limiter'
import { clientIpKey } from '@saas/plugins-core/network'
import { userKey } from '#utils/rate_limit_keys'

/**
 * Authenticated plugin routes: 300 requests per minute per user.
 * Must run after the auth middleware.
 */
export const pluginThrottle = defineThrottle('plugin', 300, '1 minute', userKey)

/**
 * Public plugin routes: 20 requests per minute per client address (per /64 for IPv6).
 */
export const pluginPublicThrottle = defineThrottle(
  'pluginPublic',
  20,
  '1 minute',
  (ctx) => `ip_${clientIpKey(ctx.request.ip())}`
)
