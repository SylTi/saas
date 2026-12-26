import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

/** SHA-256, hex: what the tables keep of codes and tokens */
export function hashSecret(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * A code or refresh token, `<tenantId>.<random>`: the token endpoint is tenantless and finds
 * the tenant whose tables hold it in the value.
 */
export function newTenantSecret(tenantId: number): string {
  return `${tenantId}.${randomBytes(32).toString('base64url')}`
}

/** The tenant of a value made by newTenantSecret(), or of an access token, or null */
export function secretTenant(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const match = /^([1-9]\d{0,9})\.[A-Za-z0-9_-]{43,128}$/.exec(value)
  if (!match) return null
  const tenantId = Number(match[1])
  return tenantId <= 2_147_483_647 ? tenantId : null
}

const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/

/** Whether a code_challenge can be the S256 challenge of a verifier */
export function isS256Challenge(value: unknown): value is string {
  return typeof value === 'string' && CHALLENGE.test(value)
}

/** PKCE S256 (RFC 7636): BASE64URL(SHA256(verifier)) equals the challenge */
export function verifyPkce(verifier: unknown, challenge: string): boolean {
  if (typeof verifier !== 'string' || !VERIFIER.test(verifier)) return false
  const computed = Buffer.from(createHash('sha256').update(verifier).digest('base64url'))
  const expected = Buffer.from(challenge)
  return computed.length === expected.length && timingSafeEqual(computed, expected)
}
