import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { runRequestTransaction } from '#utils/request_transaction'
import { setSystemRlsContext } from '#utils/rls_context'

/**
 * Admin Context Middleware
 *
 * Sets system RLS context (user_id=0, tenant_id=0) for admin routes.
 * This allows admin users to query all tenants and subscriptions
 * without RLS filtering.
 *
 * SECURITY CONSIDERATIONS:
 * - This middleware must only be applied to routes protected by admin middleware
 * - It grants cross-tenant access, bypassing normal RLS tenant isolation
 * - Admin actions are still audit-logged through AuditContext
 * - Uses transaction-scoped context (is_local=true) to prevent cross-request leaks
 *
 * IMPLEMENTATION:
 * Sets ctx.tenantDb which BaseModel uses automatically for all queries.
 * When AuthContextMiddleware already opened the request transaction, that
 * transaction is reused and switched to the system context.
 *
 * USAGE:
 * Apply after auth and admin middleware to ensure user is authenticated admin:
 *   .use([middleware.auth(), middleware.authContext(), middleware.admin(), middleware.adminContext()])
 */
export default class AdminContextMiddleware {
  async handle(ctx: HttpContext, next: NextFn): Promise<void> {
    // Wrap entire request in a transaction with system RLS context
    // Using is_local=true ensures context is transaction-scoped, not connection-scoped
    // This prevents privilege leakage if the connection is returned to the pool
    await runRequestTransaction(ctx, async (trx) => {
      await setSystemRlsContext(trx)

      // Set tenantDb which BaseModel uses for automatic RLS binding
      ctx.tenantDb = trx

      await next()
    })
  }
}
