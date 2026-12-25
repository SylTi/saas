import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * app.apply_tenant_rls() changed any table with the privileges of its owner, could be called
 * by every database role, and resolved names through the search_path of the caller.
 *
 * It now runs with the privileges of the caller and a fixed search_path, and only the role
 * that runs the migrations may call it. Migrations own the tables they create, so plugin
 * migrations keep working. One that runs under another role needs:
 *   GRANT EXECUTE ON FUNCTION app.apply_tenant_rls(regclass) TO that_role;
 */
export default class extends BaseSchema {
  async up(): Promise<void> {
    await this.replaceFunction('SECURITY INVOKER SET search_path = pg_catalog, public')
    await this.db.rawQuery(`REVOKE ALL ON FUNCTION app.apply_tenant_rls(regclass) FROM PUBLIC;`)
  }

  async down(): Promise<void> {
    // CREATE OR REPLACE also drops the search_path setting
    await this.replaceFunction('SECURITY DEFINER')
    await this.db.rawQuery(`GRANT EXECUTE ON FUNCTION app.apply_tenant_rls(regclass) TO PUBLIC;`)
  }

  private async replaceFunction(options: string): Promise<void> {
    await this.db.rawQuery(`
      CREATE OR REPLACE FUNCTION app.apply_tenant_rls(_table regclass)
      RETURNS void
      LANGUAGE plpgsql
      ${options}
      AS $$
      DECLARE
        _table_name text;
        _schema_name text;
        _policy_prefix text;
      BEGIN
        -- Extract schema and table name
        SELECT n.nspname, c.relname
        INTO _schema_name, _table_name
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.oid = _table;

        -- Create a policy prefix based on table name (truncated to avoid name length issues)
        _policy_prefix := LEFT(_table_name, 50);

        -- Enable RLS
        EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', _schema_name, _table_name);
        EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY', _schema_name, _table_name);

        -- Create SELECT policy (uses existing app_current_tenant_id() function)
        EXECUTE format(
          'CREATE POLICY %I ON %I.%I FOR SELECT USING (tenant_id = app_current_tenant_id())',
          _policy_prefix || '_tenant_select',
          _schema_name,
          _table_name
        );

        -- Create INSERT policy
        EXECUTE format(
          'CREATE POLICY %I ON %I.%I FOR INSERT WITH CHECK (tenant_id = app_current_tenant_id())',
          _policy_prefix || '_tenant_insert',
          _schema_name,
          _table_name
        );

        -- Create UPDATE policy
        EXECUTE format(
          'CREATE POLICY %I ON %I.%I FOR UPDATE USING (tenant_id = app_current_tenant_id())',
          _policy_prefix || '_tenant_update',
          _schema_name,
          _table_name
        );

        -- Create DELETE policy
        EXECUTE format(
          'CREATE POLICY %I ON %I.%I FOR DELETE USING (tenant_id = app_current_tenant_id())',
          _policy_prefix || '_tenant_delete',
          _schema_name,
          _table_name
        );
      END;
      $$;
    `)
  }
}
