/**
 * Plugin State Lookup
 *
 * Database connections for reading the plugin states of another tenant than the caller's.
 */

import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

const LOOKUP_CONNECTION = 'plugin_state_lookup'
const MAX_LOOKUP_CONNECTIONS = 2

/**
 * Run a callback in a transaction on a small connection pool of its own.
 *
 * The caller often holds a connection of the main pool for its tenant. It cannot be used for
 * another identity, which the queries that the plugin runs in parallel would get too. Waiting
 * for a second one of the same pool could leave concurrent requests waiting on each other.
 *
 * The callback must only run its queries: waiting for anything else could block this pool.
 */
export async function withLookupTransaction<T>(
  applyContext: (trx: TransactionClientContract) => Promise<void>,
  callback: (trx: TransactionClientContract) => Promise<T>
): Promise<T> {
  const primary = db.manager.get(db.primaryConnectionName)
  if (primary && !db.manager.has(LOOKUP_CONNECTION)) {
    db.manager.add(LOOKUP_CONNECTION, {
      ...primary.config,
      pool: { min: 0, max: MAX_LOOKUP_CONNECTIONS },
    })
  }
  return db.connection(LOOKUP_CONNECTION).transaction(async (trx) => {
    await applyContext(trx)
    return callback(trx)
  })
}
