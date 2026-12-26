import { loadMainAppDesign } from '@saas/config/main-app'
import { isSafeMode } from '@/lib/server/safe-mode'

/**
 * First path segments the host owns: its routes under app/ and the sources of
 * the redirects in next.config.ts. A main-app public page must not shadow them,
 * or the proxy would serve a host route without login.
 */
export const HOST_ROOT_SEGMENTS: readonly string[] = [
  '.well-known',
  'admin',
  'api',
  'app',
  'apps',
  'auth',
  'billing',
  'book',
  'dashboard',
  'f',
  'forgot-password',
  'login',
  'p',
  'plugins',
  'profile',
  'register',
  'reset-password',
  'support',
  'team',
  'tenant',
  'verify-email',
]

const PUBLIC_PAGE_PATH = /^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*)?$/

/**
 * Whether `path` may be served as a main-app public page: an exact, normalized
 * path outside the host routes.
 */
export function isAllowedPublicPagePath(path: unknown): path is string {
  if (typeof path !== 'string' || !PUBLIC_PAGE_PATH.test(path)) {
    return false
  }
  const firstSegment = path.split('/')[1]
  return !HOST_ROOT_SEGMENTS.includes(firstSegment)
}

/**
 * The public page paths the main-app design declares, without the invalid ones.
 * Empty in safe mode and when the design cannot be loaded.
 */
export async function getMainAppPublicPaths(): Promise<string[]> {
  if (isSafeMode()) {
    return []
  }

  let declared: unknown
  try {
    declared = (await loadMainAppDesign()).publicPages
  } catch (error) {
    console.error('[main-app] Public pages are unavailable: the design failed to load:', error)
    return []
  }

  if (declared === undefined) {
    return []
  }
  if (!Array.isArray(declared)) {
    console.error('[main-app] design.publicPages must be an array of paths')
    return []
  }

  return declared.filter((path) => {
    const allowed = isAllowedPublicPagePath(path)
    if (!allowed) {
      console.error(
        `[main-app] Ignoring public page ${JSON.stringify(path)}: use a normalized path outside the host routes`
      )
    }
    return allowed
  })
}
