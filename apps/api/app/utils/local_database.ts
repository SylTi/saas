const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])

export interface DatabaseTarget {
  host: string
  database: string
}

/**
 * Explains why a destructive script must not run against this database.
 *
 * @param target - Database the application is configured to use
 * @param expectedDatabase - Exact database name required, if any
 * @returns The reason, or null when the target is safe
 */
export function findUnsafeTargetReason(
  target: DatabaseTarget,
  expectedDatabase?: string
): string | null {
  if (!LOCAL_HOSTS.has(target.host)) {
    return `DB_HOST is "${target.host}", not a local database`
  }
  if (expectedDatabase && target.database !== expectedDatabase) {
    return `DB_DATABASE is "${target.database}", expected "${expectedDatabase}"`
  }
  return null
}
