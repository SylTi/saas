import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { getApiBaseUrl } from '@/lib/server/api-base-url'
import { buildAuthCookieHeader } from '@/lib/server/auth-cookies'
import { getMainAppPublicPaths } from '@/lib/server/main-app-public-paths'
import { getHomePath } from '@/lib/server/home-path'

const AUTH_FETCH_TIMEOUT_MS = 3000

/**
 * Public routes that don't require authentication
 */
const publicRoutes = [
  '/',
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/tenant/invite',
  '/auth/callback', // OAuth failures land here without a session
  '/p', // Public plugin pages
]

/**
 * Routes that require admin role
 */
const adminRoutes = ['/admin']

type UserRole = 'admin' | 'user' | 'guest'

/**
 * Only a 401 from the API means "signed out". Timeouts, rate limiting, 5xx and
 * malformed answers say nothing about the session.
 */
type SessionCheck =
  | { status: 'authenticated'; role: UserRole }
  | { status: 'unauthenticated' }
  | { status: 'unavailable' }

/**
 * Check if path matches any of the given routes
 */
function matchesRoute(pathname: string, routes: string[]): boolean {
  return routes.some((route) => pathname === route || pathname.startsWith(`${route}/`))
}

/**
 * Check if path is a static asset or API route
 */
function isStaticOrApi(pathname: string): boolean {
  return (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/api') ||
    pathname.includes('.') // Files with extensions (favicon.ico, etc.)
  )
}

function parseRoleFromAuthMeResponse(payload: unknown): UserRole | null {
  if (!payload || typeof payload !== 'object') {
    return null
  }

  const maybeData = (payload as { data?: unknown }).data
  if (!maybeData || typeof maybeData !== 'object') {
    return null
  }

  const role = (maybeData as { role?: unknown }).role
  if (role === 'admin' || role === 'user' || role === 'guest') {
    return role
  }

  return null
}

async function checkSession(request: NextRequest): Promise<SessionCheck> {
  let apiBaseUrl: string
  try {
    apiBaseUrl = getApiBaseUrl()
  } catch (error) {
    console.error('[proxy]', error instanceof Error ? error.message : error)
    return { status: 'unauthenticated' }
  }

  const cookieHeader = buildAuthCookieHeader(request.cookies.getAll())
  if (!cookieHeader) {
    return { status: 'unauthenticated' }
  }

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), AUTH_FETCH_TIMEOUT_MS)

  try {
    const response = await fetch(`${apiBaseUrl}/api/v1/auth/me`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Cookie: cookieHeader,
      },
      cache: 'no-store',
      signal: controller.signal,
    })

    if (response.status === 401) {
      return { status: 'unauthenticated' }
    }

    if (!response.ok) {
      console.error(`[proxy] Session check failed: API returned ${response.status}`)
      return { status: 'unavailable' }
    }

    const role = parseRoleFromAuthMeResponse((await response.json()) as unknown)
    return role ? { status: 'authenticated', role } : { status: 'unavailable' }
  } catch (error) {
    console.error('[proxy] Session check failed:', error instanceof Error ? error.message : error)
    return { status: 'unavailable' }
  } finally {
    clearTimeout(timeoutId)
  }
}

/**
 * Fails closed without signing the user out: the page is not served, but the
 * session is kept and a reload works as soon as the API answers again.
 */
function serviceUnavailable(): NextResponse {
  return new NextResponse(
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Service unavailable</title></head>' +
      '<body><h1>Service temporarily unavailable</h1>' +
      '<p>We could not verify your session. You are still signed in; please reload the page in a moment.</p>' +
      '</body></html>',
    {
      status: 503,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Retry-After': '5',
      },
    }
  )
}

function redirectToLogin(request: NextRequest): NextResponse {
  const loginUrl = new URL('/login', request.url)
  const returnTo = `${request.nextUrl.pathname}${request.nextUrl.search}`
  loginUrl.searchParams.set('returnTo', returnTo)
  return NextResponse.redirect(loginUrl)
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl

  // Skip static assets and API routes
  if (isStaticOrApi(pathname)) {
    return NextResponse.next()
  }

  // Skip public routes, including the main-app pages declared public
  if (matchesRoute(pathname, publicRoutes) || (await getMainAppPublicPaths()).includes(pathname)) {
    return NextResponse.next()
  }

  // Verify session and role directly from backend source of truth.
  const session = await checkSession(request)
  if (session.status === 'unavailable') {
    return serviceUnavailable()
  }
  if (session.status === 'unauthenticated') {
    return redirectToLogin(request)
  }

  if (matchesRoute(pathname, adminRoutes) && session.role !== 'admin') {
    // Not an admin, redirect to the signed-in home
    return NextResponse.redirect(new URL(await getHomePath(), request.url))
  }

  return NextResponse.next()
}

export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - public folder files
     */
    '/((?!_next/static|_next/image|favicon.ico|.*\\..*|api).*)',
  ],
}
