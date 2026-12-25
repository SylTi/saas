/**
 * Schema Version Helper
 *
 * Re-exports from @saas/plugins-core for backward compatibility.
 * New code should import directly from @saas/plugins-core/migrations.
 *
 * Also provides additional helpers that use the default db connection.
 */

import app from '@adonisjs/core/services/app'
import type { Database } from '@adonisjs/lucid/database'
import {
  setPluginSchemaVersion as coreSetPluginSchemaVersion,
  getPluginSchemaVersion as coreGetPluginSchemaVersion,
  type DatabaseClient,
} from '@saas/plugins-core/migrations'

// Re-export type
export type { DatabaseClient }

/**
 * Get the database instance from the app container.
 * This ensures we get the db after it's properly initialized.
 */
async function getDb(): Promise<Database> {
  return app.container.make('lucid.db')
}

/**
 * Set the schema version for a plugin.
 * Uses the default db connection if none provided.
 */
export async function setPluginSchemaVersion(
  pluginId: string,
  schemaVersion: number,
  database?: DatabaseClient
): Promise<void> {
  const dbClient = database || (await getDb())
  return coreSetPluginSchemaVersion(pluginId, schemaVersion, dbClient)
}

/**
 * Get the current schema version for a plugin.
 * Uses the default db connection if none provided.
 */
export async function getPluginSchemaVersion(
  pluginId: string,
  database?: DatabaseClient
): Promise<number> {
  const dbClient = database || (await getDb())
  return coreGetPluginSchemaVersion(pluginId, dbClient)
}
