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

import {
  ROLE_PERMISSIONS,
  SENSITIVE_ACTIONS,
  ALL_ACTIONS,
  type TenantAction,
} from '#constants/permissions'
import type { TenantRole } from '#constants/roles'
import { importOptional } from '#utils/optional_import'

/**
 * Contract of the optional `#services/rbac_extension` module, which must export an object of
 * this type named `rbacExtension`. It can only define actions that ACTIONS does not have.
 */
export interface RbacExtension {
  rolePermissions: Record<string, readonly string[]>
  sensitiveActions: readonly string[]
}

const extensionModule = await importOptional(
  // @ts-ignore - Optional module: not installed by default
  () => import('#services/rbac_extension'),
  'services/rbac_extension'
)
const extension: RbacExtension | null = extensionModule ? extensionModule.rbacExtension : null

const CORE_ACTIONS: ReadonlySet<string> = new Set(ALL_ACTIONS)

/**
 * Look up the permissions of a role. Only the map's own keys count, so a role named after
 * an inherited object property ('constructor', 'toString', ...) is unknown.
 */
function lookupRolePermissions<T extends string>(
  rolePermissions: Record<string, readonly T[]>,
  role: string
): readonly T[] {
  return Object.hasOwn(rolePermissions, role) ? rolePermissions[role] : []
}

/**
 * Check if a role has permission to perform an action.
 * An action that is not a core one is looked up in the optional extension.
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
 * ```
 */
export function can(role: TenantRole | string, action: TenantAction | string): boolean {
  if (!CORE_ACTIONS.has(action)) {
    // Deny by default when no extension defines it
    return extension
      ? lookupRolePermissions(extension.rolePermissions, role).includes(action)
      : false
  }

  // Deny by default for unknown roles
  return getPermissionsForRole(role).includes(action as TenantAction)
}

/**
 * Check if an action is considered sensitive and should be logged.
 * An action that is not a core one is looked up in the optional extension.
 *
 * @param action - The action to check
 * @returns true if the action is sensitive
 */
export function isSensitiveAction(action: TenantAction | string): boolean {
  if (!CORE_ACTIONS.has(action)) {
    return extension?.sensitiveActions.includes(action) ?? false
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
  return lookupRolePermissions(ROLE_PERMISSIONS, role)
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
