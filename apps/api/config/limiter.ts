import env from '#start/env'
import { configProvider } from '@adonisjs/core'
import { defineConfig, stores } from '@adonisjs/limiter'
import type { InferLimiters } from '@adonisjs/limiter/types'

const LIMITER_CONNECTION = 'limiter'

/**
 * Database store on its own small connection pool.
 *
 * Most throttled requests already hold a connection of the main pool for their RLS
 * transaction. Taking a second one from the same pool could leave concurrent
 * requests waiting on each other. The pool opens on first use.
 */
const databaseStore = configProvider.create(async (app) => {
  const db = await app.container.make('lucid.db')
  const primary = db.manager.get(db.primaryConnectionName)
  if (primary) {
    db.manager.add(LIMITER_CONNECTION, { ...primary.config, pool: { min: 0, max: 5 } })
  }
  return stores
    .database({ connectionName: LIMITER_CONNECTION, tableName: 'rate_limits' })
    .resolver(app)
})

const limiterConfig = defineConfig({
  /**
   * The default store to use for rate limiting, selected with LIMITER_STORE.
   * Memory counts per process: only correct for a single-instance deployment.
   * Use the database store when several API instances run.
   */
  default: env.get('LIMITER_STORE', 'memory'),

  stores: {
    /**
     * Memory store for rate limiting.
     * Suitable for single-instance or testing.
     */
    memory: stores.memory({}),

    /**
     * PostgreSQL store shared by all instances ("rate_limits" table).
     */
    database: databaseStore,
  },
})

export default limiterConfig

declare module '@adonisjs/limiter/types' {
  export interface LimitersList extends InferLimiters<typeof limiterConfig> {}
}
