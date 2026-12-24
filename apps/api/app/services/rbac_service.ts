/**
 * RBAC Service
 *
 * Pure, deterministic authorization logic for tenant-scoped access control.
 * No database access - all decisions are based on role and action constants.
 *
 * Principles:
 * - Deny by default
 * - Pure functions (no side effects)
 * - Fully testable without mocking
 */

import { ROLE_PERMISSIONS, SENSITIVE_ACTIONS, type TenantAction } from '#constants/permissions'
import type { TenantRole } from '#constants/roles'

/**
 * SSO permissions (enterprise feature - optional)
 * Loaded dynamically to support public repo without SSO
 */
let ssoRolePermissions: Record<string, readonly string[]> | null = null
let ssoSensitiveActions: readonly string[] = []

try {
  // @ts-ignore - Enterprise feature: module may not exist on public repo
  const ssoModule = await import('#constants/permissions_sso')
  ssoRolePermissions = ssoModule.SSO_ROLE_PERMISSIONS
  ssoSensitiveActions = ssoModule.SSO_SENSITIVE_ACTIONS ?? []
} catch {
  // SSO module not available (public repo) - SSO actions will be denied by default
}

/**
 * Check if a role has permission to perform an action.
 * Supports both core tenant actions and SSO actions (enterprise feature).
 *
 * @param role - The tenant role to check
 * @param action - The action to verify
 * @returns true if the role is allowed to perform the action
 *
 * @example
 * ```typescript
 * can('owner', ACTIONS.TENANT_DELETE) // true
 * can('member', ACTIONS.TENANT_DELETE) // false
 * can('unknown', ACTIONS.TENANT_READ) // false (deny by default)
 * can('owner', 'sso:manage') // true (if SSO module loaded)
 * ```
 */
export function can(role: TenantRole | string, action: TenantAction | string): boolean {
  // Check SSO permissions for sso: prefixed actions (enterprise feature)
  if (typeof action === 'string' && action.startsWith('sso:')) {
    if (!ssoRolePermissions) {
      return false // SSO module not available - deny by default
    }
    const ssoPermissions = ssoRolePermissions[role]
    return ssoPermissions?.includes(action) ?? false
  }

  // Deny by default for unknown roles
  const permissions = ROLE_PERMISSIONS[role as TenantRole]
  if (!permissions) {
    return false
  }

  return permissions.includes(action as TenantAction)
}

/**
 * Check if an action is considered sensitive and should be logged.
 * Supports both core tenant actions and SSO actions (enterprise feature).
 *
 * @param action - The action to check
 * @returns true if the action is sensitive
 */
export function isSensitiveAction(action: TenantAction | string): boolean {
  // Check SSO sensitive actions for sso: prefixed actions
  if (typeof action === 'string' && action.startsWith('sso:')) {
    return ssoSensitiveActions.includes(action)
  }

  return SENSITIVE_ACTIONS.includes(action as TenantAction)
}

/**
 * Get all permissions for a given role.
 *
 * @param role - The tenant role
 * @returns Array of allowed actions, or empty array for unknown roles
 *
 * @example
 * ```typescript
 * getPermissionsForRole('member') // ['tenant:read', 'member:list', ...]
 * getPermissionsForRole('unknown') // []
 * ```
 */
export function getPermissionsForRole(role: TenantRole | string): readonly TenantAction[] {
  const permissions = ROLE_PERMISSIONS[role as TenantRole]
  return permissions ?? []
}

/**
 * Check if a role has permission to perform ALL of the given actions.
 *
 * @param role - The tenant role to check
 * @param actions - Array of actions to verify
 * @returns true if the role can perform ALL actions
 *
 * @example
 * ```typescript
 * canAll('owner', [ACTIONS.TENANT_UPDATE, ACTIONS.TENANT_DELETE]) // true
 * canAll('admin', [ACTIONS.TENANT_UPDATE, ACTIONS.TENANT_DELETE]) // false
 * canAll('member', [ACTIONS.TENANT_READ, ACTIONS.MEMBER_LIST]) // true
 * ```
 */
export function canAll(role: TenantRole | string, actions: TenantAction[]): boolean {
  return actions.every((action) => can(role, action))
}

/**
 * Check if a role has permission to perform ANY of the given actions.
 *
 * @param role - The tenant role to check
 * @param actions - Array of actions to verify
 * @returns true if the role can perform at least one action
 *
 * @example
 * ```typescript
 * canAny('member', [ACTIONS.TENANT_UPDATE, ACTIONS.TENANT_READ]) // true (can read)
 * canAny('member', [ACTIONS.TENANT_UPDATE, ACTIONS.TENANT_DELETE]) // false
 * ```
 */
export function canAny(role: TenantRole | string, actions: TenantAction[]): boolean {
  return actions.some((action) => can(role, action))
}

/**
 * Get the denied actions from a list of required actions.
 *
 * @param role - The tenant role to check
 * @param actions - Array of actions to verify
 * @returns Array of actions that are NOT allowed for this role
 *
 * @example
 * ```typescript
 * getDeniedActions('admin', [ACTIONS.TENANT_UPDATE, ACTIONS.TENANT_DELETE])
 * // Returns: ['tenant:delete']
 * ```
 */
export function getDeniedActions(
  role: TenantRole | string,
  actions: TenantAction[]
): TenantAction[] {
  return actions.filter((action) => !can(role, action))
}
