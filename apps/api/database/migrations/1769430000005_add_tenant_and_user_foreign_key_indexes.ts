import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Index the foreign keys used to list the rows of a tenant and to delete a user or a tenant.
 *
 * On a large production table, create the index with the same name beforehand using
 * CREATE INDEX CONCURRENTLY: this migration then skips it and takes no write lock.
 */
export default class extends BaseSchema {
  private readonly indexes = [
    { name: 'idx_tenant_memberships_tenant', on: 'tenant_memberships (tenant_id)' },
    { name: 'idx_tenant_invitations_tenant_status', on: 'tenant_invitations (tenant_id, status)' },
    { name: 'idx_users_current_tenant', on: 'users (current_tenant_id)' },
    { name: 'idx_tenants_owner', on: 'tenants (owner_id)' },
    { name: 'idx_auth_tokens_user', on: 'auth_tokens (user_id)' },
    { name: 'idx_notifications_recipient', on: 'notifications (recipient_id)' },
  ]

  async up(): Promise<void> {
    for (const { name, on } of this.indexes) {
      await this.db.rawQuery(`CREATE INDEX IF NOT EXISTS ${name} ON ${on};`)
    }
  }

  async down(): Promise<void> {
    for (const { name } of this.indexes) {
      await this.db.rawQuery(`DROP INDEX IF EXISTS ${name};`)
    }
  }
}
