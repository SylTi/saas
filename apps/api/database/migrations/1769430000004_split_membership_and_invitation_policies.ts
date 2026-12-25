import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Users may read their own memberships and invitations, not write them.
 *
 * Both tables had one FOR ALL policy whose "own row" clause also authorised writes: in a
 * user context, a query could insert a membership in any tenant or raise its own role.
 *
 * Writes now need the system identity or the context of the tenant. Joining, leaving and
 * role changes already run in one of those. The exception is declining an invitation, which
 * the invitee does without a tenant context and which has its own policy.
 */
export default class extends BaseSchema {
  async up(): Promise<void> {
    await this.db.rawQuery(`DROP POLICY IF EXISTS memberships_tenant_access ON tenant_memberships;`)
    await this.createPolicies(
      'tenant_memberships',
      'memberships',
      'user_id = app_current_user_id()'
    )

    await this.db.rawQuery(`DROP POLICY IF EXISTS invitations_access ON tenant_invitations;`)
    await this.createPolicies(
      'tenant_invitations',
      'invitations',
      'app_can_access_invitation(email)'
    )
    await this.db.rawQuery(`
      CREATE POLICY invitations_invitee_decline ON tenant_invitations
        FOR UPDATE
        USING (app_can_access_invitation(email))
        WITH CHECK (app_can_access_invitation(email) AND status = 'declined');
    `)
  }

  async down(): Promise<void> {
    await this.dropPolicies('tenant_memberships', 'memberships')
    await this.db.rawQuery(`
      CREATE POLICY memberships_tenant_access ON tenant_memberships
        FOR ALL
        USING (
          app_current_user_id() = 0
          OR tenant_id = app_current_tenant_id()
          OR user_id = app_current_user_id()
        );
    `)

    await this.db.rawQuery(
      `DROP POLICY IF EXISTS invitations_invitee_decline ON tenant_invitations;`
    )
    await this.dropPolicies('tenant_invitations', 'invitations')
    await this.db.rawQuery(`
      CREATE POLICY invitations_access ON tenant_invitations
        FOR ALL
        USING (
          app_current_user_id() = 0
          OR tenant_id = app_current_tenant_id()
          OR app_can_access_invitation(email)
        );
    `)
  }

  private async createPolicies(table: string, prefix: string, ownRow: string): Promise<void> {
    const systemOrTenant = 'app_current_user_id() = 0 OR tenant_id = app_current_tenant_id()'

    await this.db.rawQuery(`
      CREATE POLICY ${prefix}_select ON ${table}
        FOR SELECT USING (${systemOrTenant} OR ${ownRow});
    `)
    await this.db.rawQuery(`
      CREATE POLICY ${prefix}_insert ON ${table}
        FOR INSERT WITH CHECK (${systemOrTenant});
    `)
    // Without WITH CHECK, the new row must satisfy USING too
    await this.db.rawQuery(`
      CREATE POLICY ${prefix}_update ON ${table}
        FOR UPDATE USING (${systemOrTenant});
    `)
    await this.db.rawQuery(`
      CREATE POLICY ${prefix}_delete ON ${table}
        FOR DELETE USING (${systemOrTenant});
    `)
  }

  private async dropPolicies(table: string, prefix: string): Promise<void> {
    for (const command of ['select', 'insert', 'update', 'delete']) {
      await this.db.rawQuery(`DROP POLICY IF EXISTS ${prefix}_${command} ON ${table};`)
    }
  }
}
