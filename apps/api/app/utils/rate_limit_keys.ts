import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import type { HttpContext } from '@adonisjs/core/http'
import { canonicalizeEmail } from '#utils/email'
import { loginValidator } from '#validators/auth'
import { getPendingMfa } from '#utils/pending_mfa'

/**
 * Expand an IPv6 address into its 8 groups, in canonical lowercase hex.
 */
function expandIpv6(address: string): string[] {
  // The URL parser gives the canonical compressed form, embedded IPv4 included
  const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1)
  const [head, tail] = canonical.split('::').map((part) => (part === '' ? [] : part.split(':')))

  if (tail === undefined) {
    return head
  }
  const zeros = Array.from({ length: 8 - head.length - tail.length }, () => '0')
  return [...head, ...zeros, ...tail]
}

/**
 * Rate limit key for a client address.
 *
 * An IPv6 client usually controls a whole /64, so the key is the network, not the
 * address. An IPv4-mapped address counts as its IPv4 address.
 */
export function clientIpKey(ip: string | undefined): string {
  const address = ip?.split('%')[0] ?? ''
  const version = isIP(address)

  if (version === 0) {
    return 'unknown'
  }
  if (version === 4) {
    return address
  }

  const groups = expandIpv6(address)
  if (groups.slice(0, 6).join(':') === '0:0:0:0:0:ffff') {
    return groups
      .slice(6)
      .map((group) => Number.parseInt(group, 16))
      .flatMap((value) => [value >> 8, value & 0xff])
      .join('.')
  }
  return `${groups.slice(0, 4).join(':')}::/64`
}

/**
 * Rate limit key for the signed-in user, or for the client address of a guest.
 */
export function userKey(ctx: HttpContext): string {
  const user = ctx.auth?.user
  return user ? `user_${user.id}` : `ip_${clientIpKey(ctx.request.ip())}`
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
 * Rate limit key for the account a login request targets.
 *
 * Uses the canonical email, so every spelling that reaches the same account shares
 * one key. The email is hashed: keys end up in the limiter store. A body the login
 * route rejects never reaches a password check and is counted per address.
 */
export async function loginAccountKey(body: unknown, ip: string | undefined): Promise<string> {
  const [error, credentials] = await loginValidator.tryValidate(body)
  if (error) {
    return `invalid_${clientIpKey(ip)}`
  }
  const account = await canonicalizeEmail(credentials.email)
  return createHash('sha256').update(account).digest('hex')
}
