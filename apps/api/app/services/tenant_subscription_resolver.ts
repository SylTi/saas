import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import { systemOps } from '#services/system_operation_service'

export type ResolvedTenantSubscription = {
  tier: SubscriptionTier
  /** The active, unexpired subscription; null when the tenant is on the default tier */
  subscription: Subscription | null
}

/**
 * Effective tier of a tenant: its active unexpired subscription tier, else the
 * default tier.
 * Sets the RLS context of the tenant, so it works outside the tenant's own request.
 *
 * @param userId - Member the tier is read for; the system identity when omitted
 */
export async function resolveTenantSubscription(
  tenantId: number,
  userId?: number
): Promise<ResolvedTenantSubscription> {
  return systemOps.withTenantContext(
    tenantId,
    async (trx) => {
      const activeSubscription = await Subscription.getActiveForTenant(tenantId, trx)
      if (activeSubscription?.tier && !activeSubscription.isExpired()) {
        return { tier: activeSubscription.tier, subscription: activeSubscription }
      }
      return { tier: await SubscriptionTier.getDefaultTier(trx), subscription: null }
    },
    userId
  )
}
