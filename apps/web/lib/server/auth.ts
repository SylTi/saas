/**
 * Server-side Authentication Utilities
 *
 * These functions are for use in Server Components and Server Actions only.
 * They make direct API calls to verify user state from the database.
 *
 * ## Security Policy
 *
 * ### API URL Configuration
 * - See `api-base-url.ts` for how the API origin is resolved and trusted
 *
 * ### Cookie Forwarding
 * - Only auth and session data cookies are forwarded to the API
 * - This prevents accidental leakage of unrelated cookies (analytics, etc.)
 *
 * ### Timeout Policy
 * - Auth verification has a 5-second timeout to prevent request hangs
 * - On timeout the session is reported as `unavailable`, never as signed out
 */

import { cookies } from 'next/headers'
import { getApiBaseUrl } from './api-base-url'
import { buildAuthCookieHeader } from './auth-cookies'

/**
 * Timeout for auth verification requests in milliseconds.
 */
const AUTH_FETCH_TIMEOUT_MS = 5000

// Initialize at module load - will throw if misconfigured
const API_BASE_URL = getApiBaseUrl()

// ============================================================================
// Types
// ============================================================================

/**
 * Subscription tier data for nav context
 */
interface SubscriptionTierInfo {
  level: number
}

/**
 * User data returned from the API auth/me endpoint.
 * Extended to support server-side nav context building.
 */
export interface ServerUser {
  id: number
  email: string
  fullName: string | null
  role: 'admin' | 'user' | 'guest'
  emailVerified: boolean
  mfaEnabled: boolean
  avatarUrl: string | null
  // Nav context fields
  currentTenantId: number | null
  effectiveSubscriptionTier?: SubscriptionTierInfo
  // Future: entitlements, abilities from API
}

/**
 * Result of a session check against the API.
 */
export type ServerSession =
  | { status: 'authenticated'; user: ServerUser }
  | { status: 'unauthenticated' }
  | { status: 'unavailable' }

/**
 * Valid roles for runtime validation.
 */
const VALID_ROLES = new Set(['admin', 'user', 'guest'])

/**
 * Validate and parse API response data as ServerUser.
 * SECURITY: Runtime validation prevents trusting malformed API responses.
 *
 * @param data - Raw data from API response
 * @returns Validated ServerUser or null if validation fails
 */
function validateServerUser(data: unknown): ServerUser | null {
  if (!data || typeof data !== 'object') {
    console.error('[validateServerUser] Invalid data: not an object')
    return null
  }

  const user = data as Record<string, unknown>

  // Required fields validation
  if (typeof user.id !== 'number') {
    console.error('[validateServerUser] Invalid id: not a number')
    return null
  }

  if (typeof user.email !== 'string' || !user.email.includes('@')) {
    console.error('[validateServerUser] Invalid email')
    return null
  }

  if (typeof user.role !== 'string' || !VALID_ROLES.has(user.role)) {
    console.error('[validateServerUser] Invalid role:', user.role)
    return null
  }

  // Build validated user object with type coercion for optional fields
  const validatedUser: ServerUser = {
    id: user.id,
    email: user.email,
    fullName: typeof user.fullName === 'string' ? user.fullName : null,
    role: user.role as 'admin' | 'user' | 'guest',
    emailVerified: Boolean(user.emailVerified),
    mfaEnabled: Boolean(user.mfaEnabled),
    avatarUrl: typeof user.avatarUrl === 'string' ? user.avatarUrl : null,
    currentTenantId: typeof user.currentTenantId === 'number' ? user.currentTenantId : null,
  }

  // Optional: effectiveSubscriptionTier
  if (user.effectiveSubscriptionTier && typeof user.effectiveSubscriptionTier === 'object') {
    const tier = user.effectiveSubscriptionTier as Record<string, unknown>
    if (typeof tier.level === 'number') {
      validatedUser.effectiveSubscriptionTier = { level: tier.level }
    }
  }

  return validatedUser
}

// ============================================================================
// Auth Verification
// ============================================================================

/**
 * Verify user's current role from the database.
 *
 * This function makes a server-side call to the API to get the user's
 * current role directly from the database, bypassing any cached cookie claims.
 *
 * Use this for sensitive operations where stale role data is unacceptable.
 *
 * SECURITY:
 * - Only auth cookies are forwarded (not all cookies)
 * - Request has a timeout to prevent hangs
 * - Fails closed: a user is only returned for a valid answer from the API
 *
 * Only a 401 (or no session cookie) is `unauthenticated`. Any other failure is
 * `unavailable`: do not send the user to the login page for it.
 */
export async function verifySession(): Promise<ServerSession> {
  const cookieStore = await cookies()
  const allCookies = cookieStore.getAll()

  // Build cookie header with only auth cookies
  const cookieHeader = buildAuthCookieHeader(allCookies)

  if (!cookieHeader) {
    return { status: 'unauthenticated' }
  }

  // Create abort controller for timeout
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), AUTH_FETCH_TIMEOUT_MS)

  try {
    const response = await fetch(`${API_BASE_URL}/api/v1/auth/me`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Cookie: cookieHeader,
      },
      // Don't cache this request - we need fresh data
      cache: 'no-store',
      signal: controller.signal,
    })

    clearTimeout(timeoutId)

    if (response.status === 401) {
      return { status: 'unauthenticated' }
    }

    if (!response.ok) {
      console.error('[verifySession] API returned', response.status)
      return { status: 'unavailable' }
    }

    const data = await response.json()

    // SECURITY: Validate API response shape before using in authz decisions
    // Don't trust API JSON with a direct cast - validate at runtime
    const user = validateServerUser(data.data)
    return user ? { status: 'authenticated', user } : { status: 'unavailable' }
  } catch (error) {
    clearTimeout(timeoutId)

    // Distinguish timeout from other errors for logging
    if (error instanceof Error && error.name === 'AbortError') {
      console.error('[verifySession] Request timed out after', AUTH_FETCH_TIMEOUT_MS, 'ms')
    } else {
      console.error('[verifySession] Failed to verify user:', error)
    }

    return { status: 'unavailable' }
  }
}

/**
 * Same check for callers that only need the user.
 *
 * @returns The user, or null if not authenticated or the API could not answer
 */
export async function verifyUserFromApi(): Promise<ServerUser | null> {
  const session = await verifySession()
  return session.status === 'authenticated' ? session.user : null
}

// ============================================================================
// Nav Context Building
// ============================================================================

/**
 * Build navigation context from verified server user.
 *
 * SECURITY: This function builds the auth context server-side from verified
 * API data. Do NOT use client-supplied auth context for permission filtering.
 *
 * @param user - Verified user from verifyUserFromApi()
 * @returns Navigation context for permission filtering
 */
export function buildNavContextFromUser(user: ServerUser): {
  tenantId: string | null
  userId: string
  entitlements: Set<string>
  userRole: 'user' | 'admin' | 'guest'
  tierLevel: number
  hasMultipleTenants: boolean
} {
  // Build entitlements from role
  const entitlements = new Set<string>()
  if (user.role === 'admin') {
    entitlements.add('admin')
  }

  return {
    tenantId: user.currentTenantId ? String(user.currentTenantId) : null,
    userId: String(user.id),
    entitlements,
    userRole: user.role,
    tierLevel: user.effectiveSubscriptionTier?.level ?? 0,
    // TODO: hasMultipleTenants should come from API
    // For now, default to false - safer than assuming
    hasMultipleTenants: false,
  }
}
