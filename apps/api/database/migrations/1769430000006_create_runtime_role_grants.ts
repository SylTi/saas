import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * app.grant_runtime_role(role): give a database role exactly what the API needs to run.
 *
 * PostgreSQL ignores RLS for superusers and BYPASSRLS roles, and a table owner can turn it
 * off. The API should therefore connect as a separate role that is none of those, while
 * migrations keep running as the owner. The function refuses any other role.
 *
 * It does not grant TRUNCATE, which ignores RLS, nor any right to change the schema. Call it
 * as the role that runs the migrations: tables created later are covered through that role's
 * default privileges. It can be called again at any time.
 *
 * The `app_user` role of the Docker databases is set up here when it exists. For another
 * database, see infra/postgres/create-runtime-role.sql. Which role the API connects as is
 * unchanged by this migration.
 */
export default class extends BaseSchema {
  async up(): Promise<void> {
    await this.db.rawQuery(`
      CREATE OR REPLACE FUNCTION app.grant_runtime_role(_role name)
      RETURNS void
      LANGUAGE plpgsql
      SECURITY INVOKER
      SET search_path = pg_catalog, public
      AS $$
      DECLARE
        _attributes record;
        _table regclass;
      BEGIN
        SELECT rolsuper, rolbypassrls INTO _attributes FROM pg_roles WHERE rolname = _role;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Role "%" does not exist', _role;
        END IF;
        IF _attributes.rolsuper OR _attributes.rolbypassrls THEN
          RAISE EXCEPTION 'Role "%" bypasses row level security', _role;
        END IF;

        SELECT c.oid INTO _table
        FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace
          AND c.relkind IN ('r', 'p')
          AND pg_has_role(_role, c.relowner, 'USAGE')
        LIMIT 1;
        IF FOUND THEN
          RAISE EXCEPTION 'Role "%" owns table %: use a role that owns no table', _role, _table;
        END IF;

        EXECUTE format('REVOKE CREATE ON SCHEMA public FROM %I', _role);
        EXECUTE format('GRANT USAGE ON SCHEMA public, app TO %I', _role);

        -- The migration history is not application data
        FOR _table IN
          SELECT c.oid
          FROM pg_class c
          WHERE c.relnamespace = 'public'::regnamespace
            AND c.relkind IN ('r', 'p')
            AND c.relname NOT IN ('adonis_schema', 'adonis_schema_versions')
            AND pg_has_role(current_user, c.relowner, 'USAGE')
        LOOP
          EXECUTE format('REVOKE ALL ON TABLE %s FROM %I', _table, _role);
          EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %s TO %I', _table, _role);
        END LOOP;
        EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO %I', _role);

        -- Not executable by PUBLIC, but needed by the RLS policies and the API
        EXECUTE format(
          'GRANT EXECUTE ON FUNCTION '
          'app_is_tenant_member(integer, integer), '
          'app_check_user_membership(integer, integer), '
          'app_update_invitation_status(text, text), '
          'app_can_access_invitation(text) TO %I',
          _role
        );

        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', _role);
        EXECUTE format(
          'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I',
          _role
        );
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %I', _role);
      END;
      $$;
    `)
    await this.db.rawQuery(`REVOKE ALL ON FUNCTION app.grant_runtime_role(name) FROM PUBLIC;`)

    // Skipped when app_user is missing or unsuitable, e.g. when it runs the migrations itself
    await this.db.rawQuery(`
      DO $$
      BEGIN
        PERFORM app.grant_runtime_role('app_user');
      EXCEPTION WHEN raise_exception THEN
        RAISE NOTICE 'app_user was not set up as the runtime role: %', SQLERRM;
      END;
      $$;
    `)
  }

  /**
   * Privileges already granted are kept: revoking them would cut off a running API.
   */
  async down(): Promise<void> {
    await this.db.rawQuery(`DROP FUNCTION IF EXISTS app.grant_runtime_role(name);`)
  }
}
