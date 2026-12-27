/**
 * Plugin Enablement
 *
 * The one rule for whether a plugin is enabled for a tenant. Every check of the core asks here:
 * the plugin middlewares, the hook tenant gate, the plugin state service, the jobs, the platform
 * database and the plugin endpoints.
 *
 * - A plugin that a subscription tier includes is "tier-gated": it is enabled while the current
 *   tier of the tenant includes it, directly or through a tier of a lower level. A manual enable
 *   does not open it, a downgrade closes it, and its plugin_states row only keeps its config.
 * - Any other plugin is enabled by plugin_states.enabled.
 *
 * It is read at every check, in one query: a change of tier, or of the plugins of a tier, takes
 * effect at once.
 */

import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { FREE_TIER_SLUG } from '#models/subscription_tier'

export type PluginAccess = {
  enabled: boolean
  /** Some subscription tier includes the plugin: the tier of the tenant decides */
  tierGated: boolean
  /** From plugin_states, which a tier-gated plugin may have no row in */
  config: Record<string, unknown> | null
}

type AccessRow = {
  tenant_id: number
  plugin_id: string
  enabled: boolean
  tier_gated: boolean
  config: Record<string, unknown> | null
}

/**
 * @param tenants - SQL that lists the tenants to check, as a tenant_id column
 *
 * The current tier is the one of Tenant#getSubscriptionTier(): the tier of the latest active
 * subscription unless it expired, else the free tier while it is active, else none ("No plan",
 * which includes nothing).
 */
function accessQuery(tenants: string): string {
  return `
    SELECT t.tenant_id, p.plugin_id, ps.config,
      gate.plugin_id IS NOT NULL AS tier_gated,
      CASE WHEN gate.plugin_id IS NOT NULL THEN COALESCE(gate.included, false)
        ELSE COALESCE(ps.enabled, false) END AS enabled
    FROM (${tenants}) t
    CROSS JOIN jsonb_array_elements_text(?::jsonb) AS p(plugin_id)
    LEFT JOIN plugin_states ps ON ps.tenant_id = t.tenant_id AND ps.plugin_id = p.plugin_id
    LEFT JOIN LATERAL (
      -- No row when no tier includes the plugin: the current tier is then not looked up
      SELECT tp.plugin_id,
        bool_or(tier.id = current_tier.id OR tier.level < current_tier.level) AS included
      FROM subscription_tier_plugins tp
      JOIN subscription_tiers tier ON tier.id = tp.tier_id
      LEFT JOIN subscription_tiers current_tier ON current_tier.id = COALESCE(
        (
          SELECT CASE
            WHEN s.expires_at IS NULL OR COALESCE(s.provider_subscription_id, '') <> ''
              OR s.expires_at > now() THEN s.tier_id
          END
          FROM subscriptions s
          WHERE s.tenant_id = t.tenant_id AND s.status = 'active'
          ORDER BY s.created_at DESC
          LIMIT 1
        ),
        (SELECT id FROM subscription_tiers WHERE slug = '${FREE_TIER_SLUG}' AND is_active)
      )
      WHERE tp.plugin_id = p.plugin_id
      GROUP BY tp.plugin_id
    ) gate ON true
  `
}

export const pluginEnablement = {
  /**
   * The access of a tenant to each of these plugins.
   *
   * @param client - Bound to the tenant, or to the system
   */
  async read(
    client: TransactionClientContract,
    tenantId: number,
    pluginIds: string[]
  ): Promise<Map<string, PluginAccess>> {
    const { rows } = await client.rawQuery<{ rows: AccessRow[] }>(
      accessQuery('SELECT ?::int AS tenant_id'),
      [tenantId, JSON.stringify(pluginIds)]
    )
    return new Map(
      rows.map((row) => [
        row.plugin_id,
        { enabled: row.enabled, tierGated: row.tier_gated, config: row.config },
      ])
    )
  },

  /** The access of a tenant to one plugin */
  async readOne(
    client: TransactionClientContract,
    tenantId: number,
    pluginId: string
  ): Promise<PluginAccess> {
    const access = await this.read(client, tenantId, [pluginId])
    return access.get(pluginId)!
  },

  /**
   * The tenants a plugin is enabled for, in random order.
   *
   * @param client - Bound to the system: it reads every tenant
   */
  async listEnabledTenants(client: TransactionClientContract, pluginId: string): Promise<number[]> {
    // Every tenant may have a plugin that a tier includes, only those it enabled have another one
    const tenants = `
      SELECT id AS tenant_id FROM tenants
      WHERE EXISTS (SELECT 1 FROM subscription_tier_plugins WHERE plugin_id = ?)
        OR id IN (SELECT tenant_id FROM plugin_states WHERE plugin_id = ? AND enabled)
    `
    const { rows } = await client.rawQuery<{ rows: AccessRow[] }>(
      `SELECT tenant_id FROM (${accessQuery(tenants)}) access WHERE enabled ORDER BY random()`,
      [pluginId, pluginId, JSON.stringify([pluginId])]
    )
    return rows.map((row) => row.tenant_id)
  },
}
