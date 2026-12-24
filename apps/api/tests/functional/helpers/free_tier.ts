import SubscriptionTier from '#models/subscription_tier'
import { truncateAllTables } from '../../bootstrap.js'

/** What an administrator can do with the free tier */
export const FREE_TIER_REMOVALS: Record<string, () => Promise<void>> = {
  async deactivated() {
    const tier = await SubscriptionTier.findBySlugOrFail('free')
    await tier.merge({ isActive: false }).save()
  },
  async deleted() {
    const tier = await SubscriptionTier.findBySlugOrFail('free')
    await tier.delete()
  },
}

/** Tiers survive the truncation, which only adds the missing ones: give them back to other specs */
export async function restoreFreeTier(): Promise<void> {
  const tier = await SubscriptionTier.findBySlug('free')
  await tier?.merge({ isActive: true }).save()
  if (!tier) await truncateAllTables()
}
