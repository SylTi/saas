import type { SubscriptionTierDTO } from '@saas/shared'
import type SubscriptionTier from '#models/subscription_tier'

export function serializeTier(tier: SubscriptionTier): SubscriptionTierDTO {
  return {
    id: tier.id,
    slug: tier.slug,
    name: tier.name,
    description: null,
    level: tier.level,
    maxTeamMembers: tier.maxTeamMembers,
    priceMonthly: tier.priceMonthly,
    yearlyDiscountPercent: tier.yearlyDiscountPercent,
    features: tier.features,
    isActive: tier.isActive,
  }
}
