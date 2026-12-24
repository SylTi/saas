import { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * RLS Context Utilities for System Operations
 *
 * These helpers set PostgreSQL session variables for RLS when operating
 * outside HttpContext (webhooks, scheduled jobs, background tasks).
 *
 * IMPORTANT: user_id = 0 is reserved as the SYSTEM IDENTITY
 * ---------------------------------------------------------
 * When no real user is involved (webhooks, system processes), user_id is set to 0.
 * RLS policies MUST handle this case explicitly:
 *
 *   -- Example: Allow system (user_id = 0) to bypass user-specific checks
 *   CREATE POLICY example_policy ON some_table
 *   USING (
 *     COALESCE(current_setting('app.user_id', true), '0')::int = 0  -- system bypass
 *     OR user_id = current_setting('app.user_id', true)::int        -- normal user check
 *   );
 *
 * If a policy assumes app.user_id is always a real user (> 0), system operations
 * will be blocked. Always test RLS policies with user_id = 0.
 */

/**
 * Set RLS context on a transaction for system/webhook operations.
 *
 * This is used when operating outside HttpContext (webhooks, scheduled jobs)
 * where the automatic RLS binding from BaseModel doesn't apply.
 *
 * @param trx - The transaction to set context on
 * @param tenantId - The tenant ID to set (required for tenant-scoped tables)
 * @param userId - Optional user ID (for user-scoped tables, defaults to 0 = system).
 *   The system identity reaches the core tables of every tenant: never hand such a
 *   transaction to code that serves an anonymous request, see setTenantOnlyRlsContext()
 */
export async function setRlsContext(
  trx: TransactionClientContract,
  tenantId: number,
  userId?: number
): Promise<void> {
  // Set tenant context (required for tenant-scoped RLS policies)
  await trx.rawQuery("SELECT set_config('app.tenant_id', ?, true)", [String(tenantId)])

  // Set user context if provided, otherwise use 0 (system identity)
  // IMPORTANT: RLS policies must explicitly handle user_id = 0 for system operations
  const effectiveUserId = userId ?? 0
  await trx.rawQuery("SELECT set_config('app.user_id', ?, true)", [String(effectiveUserId)])
}

/**
 * Set RLS context for work of a tenant that has no acting user: anonymous requests, plugin
 * jobs. It is not the system identity, whose user ID (0) opens the core tables of every
 * tenant. An empty user ID reads as NULL in the policies, which matches nobody, so only the
 * conditions on the tenant can grant access.
 */
export async function setTenantOnlyRlsContext(
  trx: TransactionClientContract,
  tenantId: number
): Promise<void> {
  await trx.rawQuery(
    "SELECT set_config('app.tenant_id', ?, true), set_config('app.user_id', '', true)",
    [String(tenantId)]
  )
}

/**
 * Set RLS context for work on a tenant that does not need the system identity.
 *
 * A transaction that is already bound to the tenant keeps its context: it may be the one that
 * a plugin queries in parallel, and those queries would run with whatever is set here.
 *
 * @param userId - User to act for when the context has to be set; nobody when omitted
 */
export async function ensureTenantRlsContext(
  trx: TransactionClientContract,
  tenantId: number,
  userId?: number
): Promise<void> {
  const { rows } = await trx.rawQuery<{ rows: Array<{ tenant_id: string | null }> }>(
    "SELECT current_setting('app.tenant_id', true) AS tenant_id"
  )
  if (rows[0]?.tenant_id === String(tenantId)) {
    return
  }

  if (userId === undefined) {
    await setTenantOnlyRlsContext(trx, tenantId)
  } else {
    await setRlsContext(trx, tenantId, userId)
  }
}

/**
 * Set RLS context for system operations that don't have a specific tenant.
 * This sets user_id=0 and tenant_id=0 as the SYSTEM IDENTITY.
 *
 * Use this for:
 * - Webhook handlers that need to lookup records before knowing the tenant
 * - Scheduled jobs that operate across tenants
 * - System maintenance operations
 *
 * IMPORTANT: RLS policies MUST include a system bypass clause:
 *   OR current_setting('app.user_id', true) = '0'
 *
 * After determining the tenant, call setRlsContext(trx, tenantId) to
 * switch to proper tenant-scoped context.
 *
 * This is the only way to get cross-tenant access, so every use is logged with the
 * request and the user it was made for.
 */
export async function setSystemRlsContext(trx: TransactionClientContract): Promise<void> {
  await trx.rawQuery("SELECT set_config('app.user_id', '0', true)")
  await trx.rawQuery("SELECT set_config('app.tenant_id', '0', true)")

  const ctx = HttpContext.get()
  logger.info(
    {
      event: 'rls.system_context',
      requestId: ctx?.request.id(),
      userId: ctx?.auth?.user?.id,
      // The pattern, not the URL: some URLs contain a secret token
      route: ctx?.route?.pattern,
    },
    'Cross-tenant database context opened'
  )
}
