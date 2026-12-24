import logger from '@adonisjs/core/services/logger'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { ensureTenantRlsContext, setRlsContext, setSystemRlsContext } from '#utils/rls_context'
import { runInRlsTransaction } from '#utils/rls_transaction'
import ProcessedWebhookEvent from '#models/processed_webhook_event'
import { DateTime } from 'luxon'

/**
 * Centralized service for privileged system operations that bypass RLS.
 *
 * SECURITY CONSIDERATIONS:
 * ========================
 * This service contains operations that intentionally bypass Row-Level Security.
 * These are necessary for system maintenance and cross-tenant cleanup operations
 * that cannot be performed within normal RLS constraints.
 *
 * WHEN TO USE THIS SERVICE:
 * - Webhook event cleanup (system-level data not scoped to any tenant)
 * - Cross-tenant maintenance operations (after proper authorization checks)
 * - Scheduled job operations that span multiple tenants
 *
 * WHEN NOT TO USE THIS SERVICE:
 * - Normal CRUD operations (use models with automatic RLS binding)
 * - Operations that should respect user/tenant scope
 * - Any operation where the current user's context should apply
 *
 * ADDING NEW METHODS:
 * 1. Document the security justification for bypassing RLS
 * 2. Ensure authorization is checked BEFORE calling this service
 * 3. Log the operation for audit trail
 * 4. Keep operations atomic within transactions
 *
 * TRANSACTIONS:
 * Inside a request, these operations run in a savepoint of the request transaction (see
 * #utils/rls_transaction): they are rolled back when the request fails, and must be awaited.
 */
export default class SystemOperationService {
  /**
   * Clean up old processed webhook events.
   *
   * SECURITY JUSTIFICATION:
   * - Webhook events are system-level data, not scoped to any user or tenant
   * - This is a maintenance operation, typically run by scheduled jobs
   * - No user authorization is needed as this doesn't access user data
   *
   * @param daysOld - Delete events older than this many days (default: 30)
   * @returns Number of deleted events
   */
  async cleanupOldWebhookEvents(daysOld: number = 30): Promise<number> {
    const cutoff = DateTime.now().minus({ days: daysOld })

    // No transaction needed - single atomic delete
    const result = await ProcessedWebhookEvent.query()
      .where('processedAt', '<', cutoff.toSQL())
      .delete()

    const deletedCount = result[0] ?? 0

    logger.info(
      { daysOld, deletedCount, cutoffDate: cutoff.toISO() },
      'Cleaned up old webhook events'
    )

    return deletedCount
  }

  /**
   * Execute an operation with system RLS context (user_id=0, tenant_id=0).
   *
   * Use this for operations that need to query across tenants or access
   * system-level data before determining the specific tenant context.
   *
   * SECURITY JUSTIFICATION:
   * - Used for initial lookups in webhooks before tenant is known
   * - RLS policies must explicitly allow system identity (user_id=0)
   *
   * @param callback - Function to execute with system context
   * @returns Result of the callback
   */
  async withSystemContext<T>(callback: (trx: TransactionClientContract) => Promise<T>): Promise<T> {
    return runInRlsTransaction(setSystemRlsContext, callback)
  }

  /**
   * Execute an operation with specific tenant RLS context.
   *
   * Use this for webhook handlers or background jobs that need to
   * operate on a specific tenant's data outside of HttpContext.
   *
   * SECURITY JUSTIFICATION:
   * - Used when HttpContext is not available (webhooks, scheduled jobs)
   * - The tenantId should come from verified data (e.g., Stripe webhook payload)
   * - userId defaults to 0 (system) unless a specific user context is needed
   * - Never call it without a userId from a service that plugin routes or jobs can reach:
   *   it shares their connection, see withoutSystemIdentity()
   *
   * @param tenantId - The tenant to set context for
   * @param callback - Function to execute with tenant context
   * @param userId - Optional user ID (defaults to 0 for system operations)
   * @returns Result of the callback
   */
  async withTenantContext<T>(
    tenantId: number,
    callback: (trx: TransactionClientContract) => Promise<T>,
    userId?: number
  ): Promise<T> {
    return runInRlsTransaction((trx) => setRlsContext(trx, tenantId, userId), callback)
  }

  /**
   * Execute an operation on a tenant's data that the policies allow without the system
   * identity. The open transaction keeps its RLS context when it is bound to this tenant.
   *
   * Use this in services that plugin routes or jobs can reach: a query that the plugin runs
   * in parallel shares the connection, and as the system it would see every tenant.
   *
   * @param tenantId - The tenant whose data is needed
   * @param callback - Function to execute with tenant context
   * @param userId - User to act for when no context of this tenant is open (nobody by default)
   * @returns Result of the callback
   */
  async withoutSystemIdentity<T>(
    tenantId: number,
    callback: (trx: TransactionClientContract) => Promise<T>,
    userId?: number
  ): Promise<T> {
    return runInRlsTransaction((trx) => ensureTenantRlsContext(trx, tenantId, userId), callback)
  }
}

/**
 * Singleton instance of SystemOperationService.
 *
 * Import this for convenience:
 *   import { systemOps } from '#services/system_operation_service'
 */
export const systemOps = new SystemOperationService()
