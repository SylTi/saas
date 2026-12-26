import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * RLS helpers for the platform tables of Tier C plugins: tables that belong to the whole app
 * instead of a tenant, such as the OAuth clients of an MCP server.
 *
 * app.apply_platform_rls(table, plugin_id) enables and forces RLS, and creates one policy that
 * lets rows through only when app.platform_plugin is plugin_id. The API sets it in the
 * transactions of the plugin's platform client (`platformDb`), and nowhere else: tenant
 * requests, jobs and the system identity (app.user_id = 0) do not reach these tables.
 *
 * Like app.apply_tenant_rls(), only the role that runs the migrations may call it.
 *
 * app.assert_platform_table(table, plugin_id) fails unless RLS is enabled and forced and every
 * permissive policy of the table only admits that platform context. The API runs it at boot
 * on each declared platform table, as the runtime role.
 */
export default class extends BaseSchema {
  async up(): Promise<void> {
    await this.db.rawQuery(`
      CREATE OR REPLACE FUNCTION app.apply_platform_rls(_table regclass, _plugin_id text)
      RETURNS void
      LANGUAGE plpgsql
      SECURITY INVOKER
      SET search_path = pg_catalog, public
      AS $$
      DECLARE
        _predicate text;
      BEGIN
        IF _plugin_id IS NULL OR _plugin_id = '' THEN
          RAISE EXCEPTION 'app.apply_platform_rls() needs the id of the plugin';
        END IF;
        _predicate := format('current_setting(%L, true) = %L', 'app.platform_plugin', _plugin_id);

        EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', _table);
        EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', _table);
        EXECUTE format(
          'CREATE POLICY %I ON %s USING (%s) WITH CHECK (%s)',
          LEFT((SELECT relname FROM pg_class WHERE oid = _table), 50) || '_platform',
          _table,
          _predicate,
          _predicate
        );
      END;
      $$;
    `)
    await this.db.rawQuery(
      `REVOKE ALL ON FUNCTION app.apply_platform_rls(regclass, text) FROM PUBLIC;`
    )

    await this.db.rawQuery(`
      CREATE OR REPLACE FUNCTION app.assert_platform_table(_table regclass, _plugin_id text)
      RETURNS void
      LANGUAGE plpgsql
      STABLE
      SECURITY INVOKER
      SET search_path = pg_catalog, public
      AS $$
      DECLARE
        -- How PostgreSQL prints the predicate of app.apply_platform_rls() with this search_path
        _expected text := format(
          '(current_setting(%L::text, true) = %L::text)', 'app.platform_plugin', _plugin_id
        );
        _table_row record;
        _policy record;
        _admitting integer := 0;
        _errors text[] := ARRAY[]::text[];
      BEGIN
        IF _plugin_id IS NULL OR _plugin_id = '' THEN
          RAISE EXCEPTION 'app.assert_platform_table() needs the id of the plugin';
        END IF;

        SELECT relrowsecurity, relforcerowsecurity INTO _table_row FROM pg_class WHERE oid = _table;
        IF NOT _table_row.relrowsecurity THEN
          _errors := array_append(_errors, 'Row Level Security is not enabled');
        END IF;
        IF NOT _table_row.relforcerowsecurity THEN
          _errors := array_append(_errors, 'Row Level Security is not forced');
        END IF;

        -- Permissive policies add up, so each one must only admit the platform context.
        -- Restrictive ones can only take rows away. A missing expression admits nothing.
        FOR _policy IN
          SELECT polname,
            pg_get_expr(polqual, polrelid) AS qual,
            pg_get_expr(polwithcheck, polrelid) AS with_check
          FROM pg_policy
          WHERE polrelid = _table AND polpermissive
        LOOP
          IF coalesce(_policy.qual, _expected) <> _expected
            OR coalesce(_policy.with_check, _expected) <> _expected THEN
            _errors := array_append(
              _errors,
              format('Policy %s admits rows outside the platform context of plugin "%s"',
                _policy.polname, _plugin_id)
            );
          ELSIF _policy.qual IS NOT NULL OR _policy.with_check IS NOT NULL THEN
            _admitting := _admitting + 1;
          END IF;
        END LOOP;

        IF _admitting = 0 THEN
          _errors := array_append(
            _errors,
            format('No policy for the platform context of plugin "%s"', _plugin_id)
          );
        END IF;

        IF array_length(_errors, 1) > 0 THEN
          RAISE EXCEPTION 'Platform table validation failed for table %: %',
            _table, array_to_string(_errors, '; ');
        END IF;
      END;
      $$;
    `)
    await this.db.rawQuery(
      `GRANT EXECUTE ON FUNCTION app.assert_platform_table(regclass, text) TO PUBLIC;`
    )
  }

  async down(): Promise<void> {
    await this.db.rawQuery(`DROP FUNCTION IF EXISTS app.assert_platform_table(regclass, text);`)
    await this.db.rawQuery(`DROP FUNCTION IF EXISTS app.apply_platform_rls(regclass, text);`)
  }
}
