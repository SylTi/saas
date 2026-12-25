import { createHash } from 'node:crypto'
import type { HttpContext } from '@adonisjs/core/http'
import { clientNetwork } from '#utils/client_network'
import { canonicalizeEmail } from '#utils/email'
import { loginValidator } from '#validators/auth'
import { getPendingMfa } from '#utils/pending_mfa'

/**
 * Rate limit key for a client address.
 *
 * An IPv6 client usually controls a whole /64, so the key is the network, not the
 * address. An IPv4-mapped address counts as its IPv4 address.
 */
export function clientIpKey(ip: string | undefined): string {
  const network = clientNetwork(ip)
  if (network === null) {
    return 'unknown'
  }
  return network.includes(':') ? `${network}/64` : network
}

/**
 * Rate limit key for the signed-in user, or for the client address of a guest.
 */
export function userKey(ctx: HttpContext): string {
  const user = ctx.auth?.user
  return user ? `user_${user.id}` : `ip_${clientIpKey(ctx.request.ip())}`
}

/**
 * Rate limit key for password reset mails: the signed-in user who asks for a first
 * password, or the client address on the public form.
 */
export function forgotPasswordKey(ctx: HttpContext): string {
  return ctx.auth?.user ? userKey(ctx) : `forgot_${clientIpKey(ctx.request.ip())}`
}

/**
 * Rate limit key for the account waiting for its second factor. Without a pending
 * sign-in no code is checked, so the request is counted per address.
 */
export function mfaChallengeKey(ctx: HttpContext): string {
  const pending = getPendingMfa(ctx)
  return pending ? `user_${pending.userId}` : `ip_${clientIpKey(ctx.request.ip())}`
}

/**
 * Rate limit key for the account an email belongs to.
 *
 * Uses the canonical email, so every spelling that reaches the same account shares
 * one key. The email is hashed: keys end up in the limiter store.
 */
export async function emailAccountKey(email: string): Promise<string> {
  return createHash('sha256')
    .update(await canonicalizeEmail(email))
    .digest('hex')
}

/**
 * Rate limit key for the account a login request targets. A body the login route
 * rejects never reaches a password check and is counted per address.
 */
export async function loginAccountKey(body: unknown, ip: string | undefined): Promise<string> {
  const [error, credentials] = await loginValidator.tryValidate(body)
  if (error) {
    return `invalid_${clientIpKey(ip)}`
  }
  return emailAccountKey(credentials.email)
}
