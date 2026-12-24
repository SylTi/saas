/**
 * RBAC Guard
 *
 * Helper class for inline permission checks in controllers.
 *
 * @example
 * ```typescript
 * async update({ tenant }: HttpContext) {
 *   const guard = new RbacGuard(tenant)
 *
 *   // Soft check - returns boolean
 *   if (guard.can(ACTIONS.TENANT_UPDATE)) {
 *     // Allow full update
 *   }
 * }
 * ```
 */

import type { HttpContext } from '@adonisjs/core/http'
import { can } from '#services/rbac_service'
import type { TenantAction } from '#constants/permissions'
import type { TenantRole } from '#constants/roles'

/**
 * Custom error for RBAC denials.
 * Can be caught by the exception handler to return proper 403 responses.
 */
export class RbacDeniedError extends Error {
  public readonly deniedActions: TenantAction[]

  constructor(deniedActions: TenantAction[]) {
    super('You do not have permission to perform this action')
    this.name = 'RbacDeniedError'
    this.deniedActions = deniedActions
  }
}

/**
 * Type guard to check if an error is an RbacDeniedError.
 */
export function isRbacDeniedError(error: unknown): error is RbacDeniedError {
  return error instanceof RbacDeniedError
}

/**
 * Tenant context shape expected from the tenant middleware.
 */
export interface TenantContext {
  id: number
  membership: {
    id: number
    tenantId: number
    userId: number
    role: string
  }
}

/**
 * Type guard to check if the input is an HttpContext (has 'request' property).
 */
function isHttpContext(obj: unknown): obj is HttpContext {
  return typeof obj === 'object' && obj !== null && 'request' in obj && 'response' in obj
}

/**
 * RBAC Guard for inline permission checks.
 */
export class RbacGuard {
  private readonly role: TenantRole

  /**
   * Create a new RBAC guard from HTTP context or tenant context directly.
   *
   * @param contextOrTenant - Either HttpContext or tenant context object
   * @throws Error if tenant context is not available
   */
  constructor(contextOrTenant: HttpContext | TenantContext) {
    let tenant: TenantContext | undefined

    if (isHttpContext(contextOrTenant)) {
      // It's an HttpContext, get tenant from it
      tenant = contextOrTenant.tenant as TenantContext | undefined
    } else {
      // It's a TenantContext directly
      tenant = contextOrTenant
    }

    if (!tenant) {
      throw new Error('RbacGuard requires tenant context. Ensure tenant middleware is active.')
    }

    this.role = tenant.membership.role as TenantRole
  }

  /**
   * Check if the user can perform the given action.
   * Returns false if not authorized (soft check).
   *
   * @param action - The action to check
   * @returns true if authorized
   */
  can(action: TenantAction | string): boolean {
    return can(this.role, action)
  }
}
