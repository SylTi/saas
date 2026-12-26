import { matchesRoutePrefix } from '@/lib/routing/area'

/**
 * Path patterns used by design fields such as `fullPagePaths`:
 * an exact path (`/pricing`) or a subtree (`/app/*` matches `/app` and everything below it).
 */

export function isValidPathPattern(pattern: unknown): pattern is string {
  if (typeof pattern !== 'string' || !pattern.startsWith('/')) {
    return false
  }
  const base = pattern.endsWith('/*') ? pattern.slice(0, -2) : pattern
  return !/[*?#\s]/.test(base) && !(base.length > 1 && base.endsWith('/'))
}

export function matchesPathPattern(pathname: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) =>
    pattern.endsWith('/*') ? matchesRoutePrefix(pathname, pattern.slice(0, -2)) : pathname === pattern
  )
}
