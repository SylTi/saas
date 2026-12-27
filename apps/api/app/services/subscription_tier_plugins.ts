/**
 * Subscription Tier Plugins
 *
 * The plugins that administrators include in subscription tiers. A tier includes its own plugins
 * and those of every tier of a lower level. Whether such a plugin is enabled for a tenant is
 * decided by plugin_enablement.ts.
 */

import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { pluginRegistry } from '@saas/plugins-core'
import type { AdminSubscriptionTierDTO, TierPluginOptionDTO } from '@saas/shared'
import type SubscriptionTier from '#models/subscription_tier'
import SubscriptionTierPlugin from '#models/subscription_tier_plugin'

type TierPlugins = Pick<AdminSubscriptionTierDTO, 'plugins' | 'inheritedPlugins'>

/**
 * The plugins that a tier can include: every registered plugin but the main app, which every
 * tenant has.
 */
export function includablePlugins(): TierPluginOptionDTO[] {
  return pluginRegistry
    .getAll()
    .filter(({ manifest }) => manifest.tier !== 'main-app')
    .map(({ manifest }) => ({
      pluginId: manifest.pluginId,
      displayName: manifest.displayName ?? manifest.pluginId,
    }))
}

/**
 * The plugins of each tier, by tier ID. An inherited plugin names the lowest tier that includes
 * it. Only plugins that a tier can include are listed: one that left the deployment would make
 * the tier impossible to save, and saving the tier without it removes it.
 *
 * @param tiers - Every tier, ordered by level
 */
export async function describeTierPlugins(
  tiers: SubscriptionTier[]
): Promise<Map<number, TierPlugins>> {
  const includable = new Set(includablePlugins().map(({ pluginId }) => pluginId))
  const rows = await SubscriptionTierPlugin.query().orderBy('plugin_id')
  const pluginsByTier = Map.groupBy(
    rows.filter(({ pluginId }) => includable.has(pluginId)),
    (row) => row.tierId
  )

  return new Map(
    tiers.map((tier) => {
      const inherited = new Map<string, TierPlugins['inheritedPlugins'][number]>()
      for (const lower of tiers) {
        if (lower.level >= tier.level) {
          break
        }
        for (const { pluginId } of pluginsByTier.get(lower.id) ?? []) {
          if (!inherited.has(pluginId)) {
            const fromTier = { id: lower.id, slug: lower.slug, name: lower.name }
            inherited.set(pluginId, { pluginId, fromTier })
          }
        }
      }
      const plugins = (pluginsByTier.get(tier.id) ?? []).map((row) => row.pluginId)
      return [tier.id, { plugins, inheritedPlugins: [...inherited.values()] }]
    })
  )
}

/**
 * Replace the plugins that a tier includes itself.
 */
export async function replaceTierPlugins(
  tierId: number,
  pluginIds: string[],
  trx: TransactionClientContract
): Promise<void> {
  await SubscriptionTierPlugin.query({ client: trx }).where('tierId', tierId).delete()
  await SubscriptionTierPlugin.createMany(
    pluginIds.map((pluginId) => ({ tierId, pluginId })),
    { client: trx }
  )
}
