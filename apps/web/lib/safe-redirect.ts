/**
 * Validate a post-login redirect target to prevent open redirects.
 * Returns the target only if it is a path on this app, otherwise the fallback.
 *
 * The decision is made on the parsed URL because the parser rewrites its input:
 * it strips tabs and newlines and resolves dot segments, so a prefix check alone
 * accepts targets such as "/<TAB>/evil.com".
 */
export function getSafeRedirectPath(target: string | null, fallback: string): string {
  if (!target?.startsWith('/') || target.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(target)) {
    return fallback
  }

  const base = 'http://internal.invalid'
  let url: URL
  try {
    url = new URL(target, base)
  } catch {
    return fallback
  }

  // "/.//evil.com" stays on this origin but its path becomes the protocol-relative "//evil.com"
  if (url.origin !== base || url.pathname.startsWith('//')) {
    return fallback
  }

  // Auth routes would cause a redirect loop after login
  if (/^\/(login|register|auth)(\/|$)/.test(url.pathname)) {
    return fallback
  }

  return target
}
