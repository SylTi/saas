import { SignJWT, jwtVerify } from 'jose'
import type { HttpContext } from '@adonisjs/core/http'
import env from '#start/env'

const USER_INFO_COOKIE = 'user-info'

/**
 * Attributes identifying the cookie. A cookie is only removed when it is cleared
 * with the domain and path it was set with.
 */
function getUserInfoCookieScope(): { path: string; domain?: string } {
  return {
    path: '/',
    // In dev, set domain to localhost for cross-port cookie sharing (Next.js on 3000, API on 3333)
    ...(process.env.NODE_ENV === 'production' ? {} : { domain: 'localhost' }),
  }
}

export function clearUserInfoCookie(response: HttpContext['response']): void {
  response.clearCookie(USER_INFO_COOKIE, getUserInfoCookieScope())
}

/**
 * Payload for user info cookie - only contains role/status, not PII
 */
export interface UserInfoPayload {
  role: string
  [key: string]: unknown // Required for JWTPayload compatibility
}

/**
 * Service for creating signed cookies using jose (JWT with HS256).
 * Compatible with Next.js Edge Runtime.
 */
export default class CookieSigningService {
  private encodedKey: Uint8Array

  constructor() {
    // Use USER_COOKIE_SECRET if set, otherwise fall back to APP_KEY
    const secret = env.get('USER_COOKIE_SECRET') || env.get('APP_KEY')
    this.encodedKey = new TextEncoder().encode(secret)
  }

  /**
   * Create a signed JWT containing user role info.
   * Only signs role/status - no PII.
   */
  async sign(payload: UserInfoPayload): Promise<string> {
    return new SignJWT(payload)
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime('2h') // Match session expiry
      .sign(this.encodedKey)
  }

  /**
   * Set the signed cookie the frontend server reads to know the role of the user
   * without an API call. Only contains the role, no PII.
   */
  async setUserInfoCookie(
    response: HttpContext['response'],
    payload: UserInfoPayload
  ): Promise<void> {
    response.cookie(USER_INFO_COOKIE, await this.sign(payload), {
      ...getUserInfoCookieScope(),
      httpOnly: true, // Only read by the Next.js server
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax', // Match session cookie setting for OAuth compatibility
      maxAge: 2 * 60 * 60, // 2 hours, matches session age
    })
  }

  /**
   * Verify and decode a JWT.
   * Returns the payload if valid, null if invalid or expired.
   */
  async verify(token: string): Promise<UserInfoPayload | null> {
    try {
      const { payload } = await jwtVerify(token, this.encodedKey, {
        algorithms: ['HS256'],
      })
      return payload as unknown as UserInfoPayload
    } catch {
      return null
    }
  }
}
