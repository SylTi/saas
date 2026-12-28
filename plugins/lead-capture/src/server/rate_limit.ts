const HOUR_MS = 60 * 60 * 1000
/** Addresses kept at most: past it, the oldest windows go first */
const MAX_ADDRESSES = 10_000

/**
 * Submissions per client address and hour, in a fixed window kept in memory: each API process
 * counts its own. The core limit of public plugin routes applies on top of it.
 */
export function createRateLimiter(now: () => number = Date.now): {
  /** Count one submission; false when the address is over the limit */
  hit(key: string, limit: number): boolean
} {
  // In the order the windows started: a window that starts again moves to the end
  const windows = new Map<string, { startedAt: number; count: number }>()

  return {
    hit(key, limit) {
      const at = now()
      let window = windows.get(key)
      if (!window || at - window.startedAt >= HOUR_MS) {
        windows.delete(key)
        // Drop the windows that ended, oldest first, and stop at the first running one
        for (const [oldKey, old] of windows) {
          if (at - old.startedAt < HOUR_MS && windows.size < MAX_ADDRESSES) break
          windows.delete(oldKey)
        }
        window = { startedAt: at, count: 0 }
        windows.set(key, window)
      }
      window.count++
      return window.count <= limit
    },
  }
}
