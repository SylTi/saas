import type { HttpContext as AdonisHttpContext } from '@adonisjs/core/http'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type {
  BootPermissionsRegistrar,
  PermissionsFacade,
  PluginHttpContext,
} from '@saas/plugins-core'
import TenantMembership from '#models/tenant_membership'
import { authzService } from '#services/authz/authz_service'
import { AuthzDeniedError } from '#exceptions/authz_errors'
import { auditEventEmitter } from '#services/audit_event_emitter'
import { AUDIT_EVENT_TYPES } from '@saas/shared'
import { pluginAbilityRegistry } from '../plugin_ability_registry.js'
import { pluginPermissionGrantService } from '../plugin_permission_grant_service.js'
import {
  assertFreshContext,
  getTenantContext,
  requireTenantContext,
  type TenantContext,
} from './context.js'

type TransactionClient = TransactionClientContract

/**
 * Tenant role of any user, read from that user's own membership.
 * Returns null when the user is not a member of the current tenant.
 */
async function resolveTenantRole(
  boundContext: PluginHttpContext,
  tenantContext: TenantContext,
  userId: number
): Promise<string | null> {
  const boundTenant = boundContext.tenant as { membership?: { role?: unknown } } | undefined
  const boundRole = boundTenant?.membership?.role
  if (userId === tenantContext.userId && typeof boundRole === 'string') {
    return boundRole
  }

  const membership = await TenantMembership.query({
    client: tenantContext.tenantDb as AdonisHttpContext['tenantDb'],
  })
    .where('tenant_id', tenantContext.tenantId)
    .where('user_id', userId)
    .first()

  return membership?.role ?? null
}

function ensureAbilityId(ability: string): void {
  if (ability.includes(':')) {
    throw new Error(
      `Ability "${ability}" is invalid. Ability IDs must use "." separators, not ":".`
    )
  }
}

function toRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined
  }
  return value as Record<string, unknown>
}

/**
 * A plugin may only grant or revoke abilities of its own namespace.
 */
function ensureOwnAbility(ability: string, namespacePrefix: string): void {
  ensureAbilityId(ability)

  if (!ability.startsWith(namespacePrefix)) {
    throw new Error(`Ability "${ability}" must be in namespace "${namespacePrefix}"`)
  }
}

export function createPermissionsFacade(
  pluginId: string,
  boundContext: PluginHttpContext
): PermissionsFacade {
  const namespacePrefix = `${pluginId}.`

  return {
    async check(userId: number, ability: string, resource?: { type: string; id: string | number }) {
      assertFreshContext(pluginId, boundContext)
      ensureAbilityId(ability)

      const tenantContext = getTenantContext(boundContext)
      if (!tenantContext) {
        return false
      }

      const tenantRole = await resolveTenantRole(boundContext, tenantContext, userId)
      if (!tenantRole) {
        return false
      }

      if (ability.startsWith(namespacePrefix) && resource) {
        const hasExplicitGrant = await pluginPermissionGrantService.hasGrant(
          {
            tenantId: tenantContext.tenantId,
            pluginId,
            userId,
            ability,
            resourceType: resource.type,
            resourceId: resource.id,
          },
          tenantContext.tenantDb as TransactionClient
        )
        if (hasExplicitGrant) {
          return true
        }
      }

      const decision = await authzService.check(
        {
          tenantId: tenantContext.tenantId,
          userId,
          tenantRole,
          extra: {
            pluginId,
            pluginConfig: toRecord(boundContext.plugin?.state?.config),
          },
        },
        {
          ability,
          resource,
        }
      )
      return decision.allow
    },

    async require(
      userId: number,
      ability: string,
      resource?: { type: string; id: string | number }
    ) {
      const allowed = await this.check(userId, ability, resource)
      if (!allowed) {
        throw new AuthzDeniedError({ ability, resource })
      }
    },

    async grant(input) {
      assertFreshContext(pluginId, boundContext)
      ensureOwnAbility(input.ability, namespacePrefix)

      const tenantContext = requireTenantContext(boundContext)

      if (!(await resolveTenantRole(boundContext, tenantContext, input.userId))) {
        throw new Error('Permission grant target must be a tenant member')
      }

      await pluginPermissionGrantService.upsertGrant(
        {
          tenantId: tenantContext.tenantId,
          pluginId,
          userId: input.userId,
          ability: input.ability,
          resourceType: input.resource.type,
          resourceId: input.resource.id,
          grantedBy: input.grantedBy,
        },
        tenantContext.tenantDb as TransactionClient
      )

      await auditEventEmitter.emit({
        tenantId: tenantContext.tenantId,
        type: AUDIT_EVENT_TYPES.PLUGIN_CUSTOM,
        actor: { type: 'plugin', id: pluginId },
        resource: {
          type: input.resource.type,
          id: input.resource.id,
        },
        meta: {
          event: 'plugin.authz.grant',
          ability: input.ability,
          userId: input.userId,
          grantedBy: input.grantedBy,
        },
      })
    },

    async revoke(input) {
      assertFreshContext(pluginId, boundContext)
      ensureOwnAbility(input.ability, namespacePrefix)

      const tenantContext = requireTenantContext(boundContext)

      await pluginPermissionGrantService.revokeGrant(
        {
          tenantId: tenantContext.tenantId,
          pluginId,
          userId: input.userId,
          ability: input.ability,
          resourceType: input.resource.type,
          resourceId: input.resource.id,
        },
        tenantContext.tenantDb as TransactionClient
      )

      await auditEventEmitter.emit({
        tenantId: tenantContext.tenantId,
        type: AUDIT_EVENT_TYPES.PLUGIN_CUSTOM,
        actor: { type: 'plugin', id: pluginId },
        resource: {
          type: input.resource.type,
          id: input.resource.id,
        },
        meta: {
          event: 'plugin.authz.revoke',
          ability: input.ability,
          userId: input.userId,
        },
      })
    },
  }
}

export function createBootPermissionsRegistrar(pluginId: string): BootPermissionsRegistrar {
  return {
    registerAbilities(abilities) {
      pluginAbilityRegistry.registerAbilities(pluginId, abilities)
    },
  }
}
