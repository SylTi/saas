/*
|--------------------------------------------------------------------------
| Rate Limiter Definitions
|--------------------------------------------------------------------------
|
| Define rate limiting rules for different routes.
| These are applied via middleware in routes.ts
|
| Rate limiting is disabled in test environment to avoid flaky tests.
|
*/

import limiter from '@adonisjs/limiter/services/main'
import type { HttpContext } from '@adonisjs/core/http'
import type { MiddlewareFn } from '@adonisjs/core/types/http'
import env from '#start/env'
import { isPlaceholderEmail } from '#utils/email'
import { clientIpKey } from '@saas/plugins-core/network'
import {
  emailAccountKey,
  forgotPasswordKey,
  loginAccountKey,
  mfaChallengeKey,
  userKey,
} from '#utils/rate_limit_keys'

const isTestEnv = env.get('NODE_ENV') === 'test'

/**
 * Define a throttle that is disabled in test environment
 */
export function defineThrottle(
  name: string,
  requests: number,
  duration: string,
  resolveKey: (ctx: HttpContext) => string | Promise<string>
): MiddlewareFn {
  return limiter.define(name, async (ctx) => {
    if (isTestEnv) {
      return limiter.allowRequests(10000).every('1 minute').usingKey('test')
    }
    return limiter
      .allowRequests(requests)
      .every(duration)
      .usingKey(await resolveKey(ctx))
  })
}

/**
 * Login throttle: 5 attempts per 15 minutes per IP
 * Strict to prevent brute force attacks
 * Disabled in test environment
 */
export const loginThrottle = defineThrottle(
  'login',
  5,
  '15 minutes',
  (ctx) => `login_${clientIpKey(ctx.request.ip())}`
)

/**
 * Register throttle: 3 attempts per hour per IP
 * Prevent mass account creation
 * Disabled in test environment
 */
export const registerThrottle = defineThrottle(
  'register',
  3,
  '1 hour',
  (ctx) => `register_${clientIpKey(ctx.request.ip())}`
)

/**
 * Forgot password throttle: 3 attempts per hour per IP, or per user when signed in
 * Prevent email bombing
 * Disabled in test environment
 */
export const forgotPasswordThrottle = defineThrottle(
  'forgotPassword',
  3,
  '1 hour',
  forgotPasswordKey
)

/**
 * Count a password reset mail for the account of an email: 5 per hour, from any IP.
 * Runs after forgotPasswordThrottle, so that one address can only use 3 of the 5.
 *
 * Not a throttle: a 429 would tell that others asked for this email, so the caller answers
 * as usual and sends nothing. The hour is also the lifetime of a link: whoever uses up the
 * allowance leaves a working link in the mailbox of the owner.
 *
 * @returns false when no mail may be sent
 */
export async function countPasswordResetMail(email: string): Promise<boolean> {
  // Read on each call, so that a functional test can enforce this limit
  if (env.get('NODE_ENV') === 'test') {
    return true
  }
  const allowance = limiter.use({ requests: 5, duration: '1 hour' })
  const isAllowed = await allowance.attempt(
    `passwordResetMail_${await emailAccountKey(email)}`,
    () => true
  )
  return isAllowed ?? false
}

/**
 * A password change by an account without a password sends a reset mail instead, so it
 * uses the forgot password allowance. Any other password change is not limited here.
 */
export const firstPasswordMailThrottle: MiddlewareFn = (ctx, next) => {
  const user = ctx.auth.user
  const sendsMail = user && !user.password && !isPlaceholderEmail(user.email)
  return sendsMail ? forgotPasswordThrottle(ctx, next) : next()
}

/**
 * Admin routes throttle: More generous but still protected
 * 100 requests per minute for authenticated admins
 * Disabled in test environment
 */
export const adminThrottle = limiter.define('admin', (ctx) => {
  if (isTestEnv) {
    return limiter.allowRequests(10000).every('1 minute').usingKey('test')
  }
  const userId = ctx.auth?.user?.id ?? 'anon'
  return limiter.allowRequests(100).every('1 minute').usingKey(`admin_${userId}`)
})

/**
 * API throttle: General API rate limiting
 * Different limits for authenticated vs guest users
 * Disabled in test environment
 */
export const apiThrottle = limiter.define('api', (ctx) => {
  if (isTestEnv) {
    return limiter.allowRequests(10000).every('1 minute').usingKey('test')
  }
  if (ctx.auth?.user) {
    return limiter.allowRequests(100).every('1 minute').usingKey(`api_user_${ctx.auth.user.id}`)
  }
  return limiter
    .allowRequests(20)
    .every('1 minute')
    .usingKey(`api_ip_${clientIpKey(ctx.request.ip())}`)
})

/**
 * Login account throttle: 20 attempts per 15 minutes per submitted email, from any IP
 * Stops password and MFA code guessing spread over many addresses.
 * Must run after loginThrottle, so that one address can only use 5 of the 20.
 */
export const loginAccountThrottle = defineThrottle('loginAccount', 20, '15 minutes', (ctx) =>
  loginAccountKey(ctx.request.all(), ctx.request.ip())
)

/**
 * MFA challenge throttle: 20 codes per 15 minutes per account being signed in to, from any IP
 * Must run after loginThrottle, like loginAccountThrottle.
 */
export const mfaChallengeThrottle = defineThrottle(
  'mfaChallenge',
  20,
  '15 minutes',
  mfaChallengeKey
)

/**
 * Reset password throttle: 10 attempts per hour per IP
 * Separate from forgotPasswordThrottle so a mistyped form does not block new reset mails
 */
export const resetPasswordThrottle = defineThrottle('resetPassword', 10, '1 hour', (ctx) =>
  clientIpKey(ctx.request.ip())
)

/**
 * Sensitive action throttle: 5 attempts per 15 minutes per user
 * Shared by every route that checks a password or an MFA code of the signed-in user
 */
export const sensitiveThrottle = defineThrottle('sensitive', 5, '15 minutes', userKey)

/**
 * Resend verification throttle: 3 mails per hour per user
 */
export const resendVerificationThrottle = defineThrottle('resendVerification', 3, '1 hour', userKey)

/**
 * Billing code throttle: 10 attempts per 15 minutes per user
 * Shared by coupons and discount codes. Not keyed by tenant: a user can create
 * tenants, and each one would come with a fresh allowance.
 */
export const billingCodeThrottle = defineThrottle('billingCode', 10, '15 minutes', userKey)

/**
 * Checkout also tells whether a discount code is valid, so a checkout that carries
 * one uses the billing code allowance. A checkout without a code is not limited here.
 */
export const checkoutCodeThrottle: MiddlewareFn = (ctx, next) =>
  ctx.request.input('discountCode') ? billingCodeThrottle(ctx, next) : next()
