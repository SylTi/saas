import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import PluginPermissionGrant from '#models/plugin_permission_grant'

type GrantScope = {
  tenantId: number
  pluginId: string
  userId: number
  ability: string
  resourceType: string
  resourceId: string | number
}

type GrantInput = GrantScope & {
  grantedBy: number
}

function toResourceId(resourceId: string | number): string {
  return String(resourceId)
}

/**
 * Persistent grant operations for plugin-managed resource abilities.
 */
export default class PluginPermissionGrantService {
  async hasGrant(scope: GrantScope, client: TransactionClientContract): Promise<boolean> {
    const grant = await PluginPermissionGrant.query({ client })
      .where('tenant_id', scope.tenantId)
      .where('plugin_id', scope.pluginId)
      .where('user_id', scope.userId)
      .where('ability', scope.ability)
      .where('resource_type', scope.resourceType)
      .where('resource_id', toResourceId(scope.resourceId))
      .first()

    return Boolean(grant)
  }

  async upsertGrant(input: GrantInput, client: TransactionClientContract): Promise<void> {
    // One statement: two concurrent grants of the same scope must not fail on the unique key
    await client.rawQuery(
      `
      INSERT INTO plugin_permission_grants
        (tenant_id, plugin_id, user_id, ability, resource_type, resource_id, granted_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
      ON CONFLICT (tenant_id, plugin_id, user_id, ability, resource_type, resource_id)
      DO UPDATE SET granted_by = EXCLUDED.granted_by, updated_at = NOW()
      `,
      [
        input.tenantId,
        input.pluginId,
        input.userId,
        input.ability,
        input.resourceType,
        toResourceId(input.resourceId),
        input.grantedBy,
      ]
    )
  }

  async revokeGrant(scope: GrantScope, client: TransactionClientContract): Promise<boolean> {
    const grant = await PluginPermissionGrant.query({ client })
      .where('tenant_id', scope.tenantId)
      .where('plugin_id', scope.pluginId)
      .where('user_id', scope.userId)
      .where('ability', scope.ability)
      .where('resource_type', scope.resourceType)
      .where('resource_id', toResourceId(scope.resourceId))
      .first()

    if (!grant) {
      return false
    }

    await grant.useTransaction(client).delete()
    return true
  }
}

export const pluginPermissionGrantService = new PluginPermissionGrantService()
