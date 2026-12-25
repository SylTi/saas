import type { HttpContext } from '@adonisjs/core/http'
import TenantMembership from '#models/tenant_membership'
import { RbacGuard } from '#services/rbac_guard'
import { AuditContext } from '#services/audit_context'
import { AUDIT_EVENT_TYPES } from '#constants/audit_events'
import type { TenantAction } from '#constants/permissions'
import type { TenantRole } from '#constants/roles'

/**
 * Get the membership of the signed-in user in a tenant named by the route.
 * Answers the request when there is none.
 *
 * @returns The membership, or null when the request was refused
 */
export async function requireTenantMembership(
  { auth, response }: HttpContext,
  tenantId: number
): Promise<TenantMembership | null> {
  const membership = await TenantMembership.query()
    .where('userId', auth.user!.id)
    .where('tenantId', tenantId)
    .first()

  if (!membership) {
    response.forbidden({
      error: 'Forbidden',
      message: 'You are not a member of this tenant',
    })
  }

  return membership
}

/**
 * Check that the signed-in user may perform an action in a tenant named by the route.
 * Answers the request when they may not, and records the denied permission.
 *
 * @param message - Shown to a member whose role does not have the permission
 * @returns The membership, or null when the request was refused
 */
export async function requireTenantAction(
  ctx: HttpContext,
  tenantId: number,
  action: TenantAction,
  message: string
): Promise<TenantMembership | null> {
  const membership = await requireTenantMembership(ctx, tenantId)
  if (!membership) {
    return null
  }

  const { id, userId, role } = membership
  const guard = new RbacGuard({
    id: tenantId,
    membership: { id, tenantId, userId, role: role as TenantRole },
  })
  if (guard.can(action)) {
    return membership
  }

  new AuditContext(ctx).emitForTenant(
    AUDIT_EVENT_TYPES.RBAC_PERMISSION_DENIED,
    tenantId,
    { type: 'tenant', id: tenantId },
    { deniedActions: [action], path: ctx.request.url() }
  )
  ctx.response.forbidden({ error: 'RbacDenied', message, deniedActions: [action] })
  return null
}
