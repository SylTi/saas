import { describe, expect, it } from 'vitest'
import { getSafeRedirectPath } from '@/lib/safe-redirect'

const APP_ORIGIN = 'https://app.example.test'

/** Decode the target the way the pages do, from the query string. */
function fromQuery(rawValue: string): string | null {
  return new URLSearchParams(`callbackUrl=${rawValue}`).get('callbackUrl')
}

describe('getSafeRedirectPath', () => {
  it.each([
    ['tab', '/\t/evil.com'],
    ['newline', '/\n/evil.com'],
    ['carriage return', '/\r/evil.com'],
    ['tab before the first slash', '\t//evil.com'],
    ['tab inside a path', '/dash\tboard'],
    ['protocol-relative', '//evil.com'],
    ['backslash', '/\\evil.com'],
    ['double backslash', '\\\\evil.com'],
    ['dot segment that leaves a protocol-relative path', '/.//evil.com'],
    ['parent segment that leaves a protocol-relative path', '/a/..//evil.com'],
    ['encoded dot segment', '/%2e//evil.com'],
    ['absolute URL', 'https://evil.com'],
    ['script URL', 'javascript:alert(1)'],
    ['relative path without a leading slash', 'dashboard'],
    ['empty string', ''],
    ['missing value', null],
  ])('falls back for %s', (_label, target) => {
    expect(getSafeRedirectPath(target, '/dashboard')).toBe('/dashboard')
  })

  it.each(['/%09/evil.com', '/%0A/evil.com', '/%0d/evil.com', '%2F%2Fevil.com', '/%5Cevil.com', '/%2Fevil.com'])(
    'falls back for the query value %s',
    (rawValue) => {
      expect(getSafeRedirectPath(fromQuery(rawValue), '/dashboard')).toBe('/dashboard')
    }
  )

  it.each(['/%2509/evil.com', '/%255Cevil.com', '/%252Fevil.com'])(
    'keeps the double-encoded query value %s on the app origin',
    (rawValue) => {
      const path = getSafeRedirectPath(fromQuery(rawValue), '/dashboard')
      expect(new URL(path, APP_ORIGIN).origin).toBe(APP_ORIGIN)
    }
  )

  it.each(['/login', '/login?x=1', '/login/', '/register', '/auth/callback?success=true', '/x/../login'])(
    'falls back for the auth route %s',
    (target) => {
      expect(getSafeRedirectPath(target, '/dashboard')).toBe('/dashboard')
    }
  )

  it.each([
    '/',
    '/dashboard',
    '/tenant/invite?token=abc',
    '/app/x?email=a@b.c&next=//evil.com#section',
    '/authors',
  ])('returns the internal path %s unchanged', (target) => {
    expect(getSafeRedirectPath(target, '/fallback')).toBe(target)
  })
})
