export type SubscriptionStatus =
  | "active"
  | "expired"
  | "cancelled"
  | "past_due";

export type PaymentProviderName = "stripe" | "paddle" | "lemonsqueezy" | "polar";

// Tier slug type for convenience
export type SubscriptionTier = "free" | "tier1" | "tier2";

// Tier display labels
export const SUBSCRIPTION_TIER_LABELS: Record<SubscriptionTier, string> = {
  free: "Free",
  tier1: "Tier 1",
  tier2: "Tier 2",
};

// Tier access levels for comparison
export const SUBSCRIPTION_TIER_LEVELS: Record<SubscriptionTier, number> = {
  free: 0,
  tier1: 1,
  tier2: 2,
};

export interface SubscriptionTierDTO {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  level: number;
  maxTeamMembers: number | null;
  priceMonthly: number | null;
  yearlyDiscountPercent: number | null;
  features: Record<string, unknown> | null;
  isActive: boolean;
}

/** A plugin that a tier includes through a tier of a lower level */
export interface InheritedTierPluginDTO {
  pluginId: string;
  /** The lowest tier that includes it */
  fromTier: { id: number; slug: string; name: string };
}

/** A subscription tier as administrators see it, with the plugins it includes */
export interface AdminSubscriptionTierDTO extends SubscriptionTierDTO {
  /** Plugins the tier includes itself */
  plugins: string[];
  /** Plugins it includes through tiers of a lower level */
  inheritedPlugins: InheritedTierPluginDTO[];
}

/** A plugin that an administrator can include in a tier */
export interface TierPluginOptionDTO {
  pluginId: string;
  displayName: string;
}

export interface SubscriptionDTO {
  id: number;
  tenantId: number;
  tier: SubscriptionTierDTO;
  status: SubscriptionStatus;
  startsAt: string;
  expiresAt: string | null;
  /** False when access ends at expiresAt: cancelled, about to pause, or granted for a limited time */
  willRenew: boolean;
  /** Access stops at expiresAt, but the provider can bill again later: it can still be cancelled */
  willPause: boolean;
  providerName: string | null;
  providerSubscriptionId: string | null;
  createdAt: string;
  updatedAt: string | null;
}

export interface CreateSubscriptionDTO {
  tierSlug: string;
  expiresAt?: string | null;
}

export interface UpdateSubscriptionDTO {
  tierSlug?: string;
  expiresAt?: string | null;
  status?: SubscriptionStatus;
}
