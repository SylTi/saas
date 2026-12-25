import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Deleting a user must not delete records that belong to tenants they were only a member of.
 *
 * - tenant_invitations.invited_by_id: an invitation outlives the account of its sender.
 * - discount_code_usages.user_id: usages count towards the per-tenant limit of a code, so
 *   losing them would let the tenant use the code again.
 *
 * Both columns are an audit trail of who acted, so they become NULL instead.
 */
export default class extends BaseSchema {
  async up(): Promise<void> {
    await this.replaceUserForeignKey('tenant_invitations', 'invited_by_id', 'SET NULL')

    await this.db.rawQuery(`ALTER TABLE discount_code_usages ALTER COLUMN user_id DROP NOT NULL;`)
    await this.replaceUserForeignKey('discount_code_usages', 'user_id', 'SET NULL')
  }

  async down(): Promise<void> {
    await this.replaceUserForeignKey('tenant_invitations', 'invited_by_id', 'CASCADE')

    // The previous schema cannot hold usages of deleted users: it would have deleted them
    await this.db.rawQuery(`SELECT set_config('app.user_id', '0', true);`)
    await this.db.rawQuery(`DELETE FROM discount_code_usages WHERE user_id IS NULL;`)
    await this.db.rawQuery(`ALTER TABLE discount_code_usages ALTER COLUMN user_id SET NOT NULL;`)
    await this.replaceUserForeignKey('discount_code_usages', 'user_id', 'CASCADE')
  }

  /**
   * Constraint names are looked up because tenant_invitations was renamed after creation.
   */
  private async replaceUserForeignKey(
    table: string,
    column: string,
    onDelete: 'SET NULL' | 'CASCADE'
  ): Promise<void> {
    await this.db.rawQuery(`
      DO $$
      DECLARE
        constraint_name text;
      BEGIN
        FOR constraint_name IN
          SELECT con.conname
          FROM pg_constraint con
          JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = ANY (con.conkey)
          WHERE con.conrelid = 'public.${table}'::regclass
            AND con.contype = 'f'
            AND att.attname = '${column}'
        LOOP
          EXECUTE format('ALTER TABLE public.${table} DROP CONSTRAINT %I', constraint_name);
        END LOOP;

        ALTER TABLE public.${table}
          ADD CONSTRAINT ${table}_${column}_foreign
          FOREIGN KEY (${column}) REFERENCES public.users (id) ON DELETE ${onDelete};
      END;
      $$;
    `)
  }
}
