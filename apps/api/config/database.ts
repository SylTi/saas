import env from '#start/env'
import { defineConfig } from '@adonisjs/lucid'
import { getPluginMigrationPaths } from '@saas/config/plugins/migrations'
import { resolveRuntimeCredentials, resolveTlsOptions } from '#utils/database_options'

/**
 * Database configuration.
 *
 * Plugin migrations are discovered via the @saas/config resolver.
 * This uses static loader maps and plugin.meta.json (no fs scanning).
 *
 * SPEC COMPLIANCE:
 * - No runtime fs scanning (uses @pkg/config loader maps)
 * - Resolver lives in @pkg/config (package that owns plugin deps)
 * - Migration discovery is metadata-driven (plugin.meta.json)
 */

const owner = { user: env.get('DB_USER'), password: env.get('DB_PASSWORD') }

const server = {
  host: env.get('DB_HOST'),
  port: env.get('DB_PORT'),
  database: env.get('DB_DATABASE'),
  ssl: resolveTlsOptions(env.get('DB_SSL'), env.get('DB_SSL_CA')),
}

const migrations = {
  naturalSort: true,
  paths: [
    'database/migrations',
    // Plugin migrations - resolved from @pkg/config using plugin.meta.json
    ...getPluginMigrationPaths(),
  ],
}

const dbConfig = defineConfig({
  connection: 'postgres',
  connections: {
    /**
     * Used by the API. PostgreSQL only enforces RLS here when the role is neither a
     * superuser nor BYPASSRLS: see DB_ENFORCE_RLS and DB_APP_USER.
     */
    postgres: {
      client: 'pg',
      connection: {
        ...server,
        ...resolveRuntimeCredentials(env.get('DB_ENFORCE_RLS'), owner, {
          user: env.get('DB_APP_USER'),
          password: env.get('DB_APP_PASSWORD'),
        }),
      },
      migrations,
    },

    /**
     * Owner of the tables, for migrations, seeding and test cleanup only. When
     * DB_ENFORCE_RLS is on: node ace migration:run --connection=postgres_admin
     */
    postgres_admin: {
      client: 'pg',
      connection: { ...server, ...owner },
      migrations,
    },
  },
})

export default dbConfig
