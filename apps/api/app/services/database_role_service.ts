import type { QueryClientContract } from '@adonisjs/lucid/types/database'

export interface DatabaseRole {
  name: string
  /** Superuser or BYPASSRLS: PostgreSQL applies no RLS policy to it */
  bypassesRls: boolean
  /** A table owner is subject to FORCE RLS, but is allowed to turn it off */
  ownsTables: boolean
}

export class RlsBypassError extends Error {
  constructor(role: DatabaseRole) {
    super(
      `The API is connected to the database as "${role.name}", which bypasses row level security: ` +
        'tenant isolation is not enforced by the database. Connect as a restricted role: ' +
        'DB_ENFORCE_RLS and DB_APP_USER, see infra/postgres/create-runtime-role.sql.'
    )
    this.name = 'RlsBypassError'
  }
}

/**
 * Describe the role of a database connection.
 */
export async function getDatabaseRole(client: QueryClientContract): Promise<DatabaseRole> {
  const result = await client.rawQuery<{
    rows: Array<{ name: string; bypasses_rls: boolean; owns_tables: boolean }>
  }>(`
    SELECT
      r.rolname AS name,
      (r.rolsuper OR r.rolbypassrls) AS bypasses_rls,
      EXISTS (
        SELECT 1 FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace
          AND c.relkind IN ('r', 'p')
          AND pg_has_role(r.oid, c.relowner, 'USAGE')
      ) AS owns_tables
    FROM pg_roles r
    WHERE r.rolname = current_user
  `)
  const row = result.rows[0]
  return { name: row.name, bypassesRls: row.bypasses_rls, ownsTables: row.owns_tables }
}

/**
 * Report a role that weakens tenant isolation.
 *
 * @returns the warning to log, or null when the role is subject to RLS and owns no table
 * @throws {RlsBypassError} when enforcement was requested but the role bypasses it
 */
export function checkDatabaseRole(
  role: DatabaseRole,
  options: { enforceRls: boolean }
): string | null {
  if (role.bypassesRls) {
    const error = new RlsBypassError(role)
    if (options.enforceRls) {
      throw error
    }
    return error.message
  }

  if (role.ownsTables) {
    return `The API is connected to the database as "${role.name}", which owns tables and can disable their row level security. Use a separate role for migrations.`
  }

  return null
}
