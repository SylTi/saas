import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * app_get_tenant_public() and app_get_invitation_by_token() set app.user_id to the system
 * identity and left it there, so the rest of the caller's transaction ran with cross-tenant
 * access. They now restore the previous value, like app_check_user_membership().
 */
export default class extends BaseSchema {
  async up(): Promise<void> {
    await this.replaceFunctions(
      `DECLARE
        original_user_id text;
      BEGIN
        original_user_id := current_setting('app.user_id', true);
`,
      `
        -- An empty value means "no context"
        PERFORM set_config('app.user_id', COALESCE(original_user_id, ''), true);`
    )
  }

  async down(): Promise<void> {
    await this.replaceFunctions('BEGIN', '')
  }

  /**
   * @param enter - Start of both function bodies, up to BEGIN and what follows it
   * @param leave - Statements run after the lookup
   */
  private async replaceFunctions(enter: string, leave: string): Promise<void> {
    await this.db.rawQuery(`
      CREATE OR REPLACE FUNCTION app_get_tenant_public(p_tenant_id integer)
      RETURNS TABLE(id integer, name text, slug text)
      LANGUAGE plpgsql
      STABLE
      SECURITY DEFINER
      SET search_path = public
      AS $$
      ${enter}
        -- Set system user to bypass RLS (this is a public endpoint, no user context)
        PERFORM set_config('app.user_id', '0', true);

        RETURN QUERY
        SELECT t.id, t.name::text, t.slug::text
        FROM tenants t
        WHERE t.id = p_tenant_id
        LIMIT 1;
        ${leave}
      END;
      $$;
    `)

    await this.db.rawQuery(`
      CREATE OR REPLACE FUNCTION app_get_invitation_by_token(p_token text)
      RETURNS TABLE(
        id integer,
        tenant_id integer,
        email text,
        role text,
        status text,
        expires_at timestamptz,
        invited_by_id integer,
        tenant_name text,
        tenant_slug text,
        inviter_full_name text,
        inviter_email text
      )
      LANGUAGE plpgsql
      STABLE
      SECURITY DEFINER
      SET search_path = public
      AS $$
      ${enter}
        -- Set system user to bypass RLS (this is a public endpoint, no user context)
        PERFORM set_config('app.user_id', '0', true);

        RETURN QUERY
        SELECT
          i.id,
          i.tenant_id,
          i.email::text,
          i.role::text,
          i.status::text,
          i.expires_at,
          i.invited_by_id,
          t.name::text as tenant_name,
          t.slug::text as tenant_slug,
          u.full_name::text as inviter_full_name,
          u.email::text as inviter_email
        FROM tenant_invitations i
        JOIN tenants t ON t.id = i.tenant_id
        LEFT JOIN users u ON u.id = i.invited_by_id
        WHERE i.token = p_token
        LIMIT 1;
        ${leave}
      END;
      $$;
    `)
  }
}
