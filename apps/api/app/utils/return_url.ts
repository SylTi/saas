/**
 * Validate that a return URL belongs to an allowed origin to prevent open redirect attacks.
 */
export function isValidReturnUrl(url: string, allowedOrigin: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.origin === allowedOrigin
  } catch {
    return false
  }
}
