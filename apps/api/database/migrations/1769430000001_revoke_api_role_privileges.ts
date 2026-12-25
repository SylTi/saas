import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Remove every privilege of the Supabase API roles (`anon`, `authenticated`) in `public`.
 *
 * The backend never connects as one of them. Supabase grants them access to new objects by
 * default, 1768108300000 also granted them the SECURITY DEFINER functions explicitly, and
 * 1768108500000 only revoked those from PUBLIC. With the Data API enabled, the project's
 * public key could read tables without RLS and look up memberships.
 *
 * Does nothing on a plain PostgreSQL server, where these roles do not exist.
 */
export default class extends BaseSchema {
  async up(): Promise<void> {
    await this.changePrivileges('REVOKE', 'FROM')
  }

  /**
   * Restores the state a Supabase project starts with: full access for both roles.
   */
  async down(): Promise<void> {
    await this.changePrivileges('GRANT', 'TO')
  }

  private async changePrivileges(
    verb: 'REVOKE' | 'GRANT',
    preposition: 'FROM' | 'TO'
  ): Promise<void> {
    await this.db.rawQuery(`
      DO $$
      DECLARE
        api_role name;
        target record;
      BEGIN
        FOR api_role IN
          SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
        LOOP
          -- Only objects the migration role owns: extensions may own others in this schema
          FOR target IN
            SELECT
              CASE WHEN c.relkind = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END AS kind,
              c.oid::regclass::text AS name
            FROM pg_class c
            WHERE c.relnamespace = 'public'::regnamespace
              AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
              AND pg_has_role(current_user, c.relowner, 'USAGE')
            UNION ALL
            SELECT 'FUNCTION', p.oid::regprocedure::text
            FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.prokind = 'f'
              AND pg_has_role(current_user, p.proowner, 'USAGE')
          LOOP
            EXECUTE format('${verb} ALL ON %s %s ${preposition} %I', target.kind, target.name, api_role);
          END LOOP;

          -- Objects created by later migrations
          EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public ${verb} ALL ON TABLES ${preposition} %I', api_role);
          EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public ${verb} ALL ON SEQUENCES ${preposition} %I', api_role);
          EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public ${verb} ALL ON FUNCTIONS ${preposition} %I', api_role);
        END LOOP;
      END;
      $$;
    `)
  }
}
