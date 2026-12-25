/**
 * Check if running in safe mode.
 * Safe mode disables all UI overrides (admin/auth) and all non-core plugins.
 * Per spec section 7.1: keeps auth and admin reachable.
 */
export function isSafeMode(): boolean {
  return process.env.SAFE_MODE === '1' || process.env.SAFE_MODE === 'true'
}
