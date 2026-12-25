/**
 * Whether the server runs in safe mode, which disables all non-core plugins.
 */
export function isSafeMode(): boolean {
  return process.env.SAFE_MODE === '1' || process.env.SAFE_MODE === 'true'
}
