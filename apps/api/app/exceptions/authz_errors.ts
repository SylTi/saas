/**
 * Custom error classes for authorization operations.
 */

import type { AuthzCheck } from '@saas/shared'

/**
 * Thrown when an authorization check fails.
 */
export class AuthzDeniedError extends Error {
  readonly code = 'AUTHZ_DENIED' as const
  readonly ability: string
  readonly resourceType?: string
  readonly resourceId?: string | number
  readonly namespace?: string

  constructor(check: AuthzCheck, reason?: string) {
    const message = reason || `Authorization denied for ability "${check.ability}"`
    super(message)
    this.name = 'AuthzDeniedError'
    this.ability = check.ability
    this.resourceType = check.resource?.type
    this.resourceId = check.resource?.id

    // Extract namespace from ability
    const dotIndex = check.ability.indexOf('.')
    if (dotIndex !== -1) {
      this.namespace = check.ability.substring(0, dotIndex)
    }
  }

  /**
   * Convert to API response format.
   */
  toResponse(): {
    error: 'AuthzDenied'
    message: string
    ability: string
    resource?: { type: string; id: string | number }
    namespace?: string
  } {
    const response: ReturnType<AuthzDeniedError['toResponse']> = {
      error: 'AuthzDenied',
      message: this.message,
      ability: this.ability,
    }

    if (this.resourceType && this.resourceId) {
      response.resource = {
        type: this.resourceType,
        id: this.resourceId,
      }
    }

    if (this.namespace) {
      response.namespace = this.namespace
    }

    return response
  }
}

/**
 * Thrown when a namespace is already registered.
 */
export class NamespaceConflictError extends Error {
  readonly code = 'NAMESPACE_CONFLICT' as const
  readonly namespace: string
  readonly existingPluginId: string
  readonly newPluginId: string

  constructor(namespace: string, existingPluginId: string, newPluginId: string) {
    super(
      `Namespace "${namespace}" is already registered by plugin "${existingPluginId}", ` +
        `cannot register for plugin "${newPluginId}"`
    )
    this.name = 'NamespaceConflictError'
    this.namespace = namespace
    this.existingPluginId = existingPluginId
    this.newPluginId = newPluginId
  }
}
