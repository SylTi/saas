import { BaseSchema } from '@adonisjs/lucid/schema'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'

/**
 * Store the SHA-256 digest of invitation tokens instead of the tokens.
 *
 * The digest is the one TenantInvitation.hashToken() computes (UTF-8 bytes, lowercase hex),
 * so links that were already sent keep working.
 *
 * Deploy this together with the code that hashes tokens: older code does not find the
 * invitations once this has run, and the links it still creates afterwards do not work.
 *
 * The queries are deferred, so that a dry run does not hash the tokens: a second pass would
 * hash the digests and break every link.
 */
export default class extends BaseSchema {
  async up(): Promise<void> {
    this.defer(async (db) => {
      await this.useSystemContext(db)
      await db.rawQuery(`
        UPDATE tenant_invitations
        SET token = encode(sha256(convert_to(token, 'UTF8')), 'hex');
      `)
    })
  }

  /**
   * Cannot be undone: a token cannot be computed from its digest, so every link sent before
   * the rollback stops working. Pending invitations are marked expired, which lets the
   * tenants invite the same people again.
   */
  async down(): Promise<void> {
    this.defer(async (db) => {
      await this.useSystemContext(db)
      await db.rawQuery(`
        UPDATE tenant_invitations SET status = 'expired' WHERE status = 'pending';
      `)
    })
  }

  /**
   * RLS is forced on this table: without a context, an owner that is subject to it would
   * update no row, silently.
   */
  private async useSystemContext(db: QueryClientContract): Promise<void> {
    await db.rawQuery(`SELECT set_config('app.user_id', '0', true);`)
  }
}
