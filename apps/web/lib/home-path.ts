import { getSafeRedirectPath } from '@/lib/safe-redirect'

/** The signed-in home when the main-app design declares none */
export const DEFAULT_HOME_PATH = '/dashboard'

/**
 * Whether `value` can be the signed-in home: a path on this site that is not an
 * auth page (a redirect loop after login) or an admin page (non-admins are sent
 * home from there).
 */
export function isValidHomePath(value: unknown): value is string {
  if (typeof value !== 'string' || value === '' || getSafeRedirectPath(value, '') !== value) {
    return false
  }
  const { pathname } = new URL(value, 'http://internal.invalid')
  return !/^\/admin(\/|$)/.test(pathname)
}
