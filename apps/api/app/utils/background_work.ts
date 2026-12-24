import { AsyncLocalStorage } from 'node:async_hooks'

const collector = new AsyncLocalStorage<Array<Promise<unknown>>>()

/**
 * Declare work that nobody awaits (action hooks, event subscribers), so that a process that
 * is about to exit can wait for it. Does nothing outside waitForBackgroundWork().
 */
export function trackBackgroundWork(work: unknown): void {
  if (work instanceof Promise) {
    collector.getStore()?.push(work)
  }
}

/**
 * Run a callback, then wait for the background work it started, including the work which
 * that work started in turn.
 *
 * @param expired - Rejects when the wait must be given up
 */
export async function waitForBackgroundWork<T>(
  callback: () => Promise<T>,
  expired: Promise<never>
): Promise<T> {
  const pending: Array<Promise<unknown>> = []

  return collector.run(pending, async () => {
    try {
      return await callback()
    } finally {
      while (pending.length > 0) {
        await Promise.race([Promise.allSettled(pending.splice(0)), expired])
      }
    }
  })
}
