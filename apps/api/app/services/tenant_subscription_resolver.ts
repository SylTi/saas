import { DateTime } from 'luxon'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import { systemOps } from '#services/system_operation_service'

export type ResolvedTenantSubscription = {
  tier: SubscriptionTier
  /** The active, unexpired subscription; null when the tenant is on the default tier */
  subscription: Subscription | null
}

function isUnexpired(subscription: Subscription): boolean {
  const expiresAt = subscription.expiresAt ?? null
  return !expiresAt || expiresAt.toMillis() > DateTime.now().toMillis()
}

/**
 * Effective tier of a tenant: its active unexpired subscription tier, else the
 * free tier.
 * Runs in system RLS context so it works outside the tenant's own request.
 */
export async function resolveTenantSubscription(
  tenantId: number
): Promise<ResolvedTenantSubscription> {
  return systemOps.withSystemContext(async (trx) => {
    const activeSubscription = await Subscription.getActiveForTenant(tenantId, trx)
    if (activeSubscription?.tier && isUnexpired(activeSubscription)) {
      return { tier: activeSubscription.tier, subscription: activeSubscription }
    }
    return { tier: await SubscriptionTier.getFreeTier(trx), subscription: null }
  })
}
