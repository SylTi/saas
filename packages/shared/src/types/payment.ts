import type {
  SubscriptionTierDTO,
  SubscriptionDTO,
  PaymentProviderName,
} from "./subscription.js";

export type PaymentInterval = "month" | "year";
export type TaxBehavior = "inclusive" | "exclusive";

/**
 * Providers whose checkout can start a free trial. The others configure trials on their own
 * price or variant, so a trial length set here could not be honored.
 */
export const CHECKOUT_TRIAL_PROVIDERS: readonly PaymentProviderName[] = ["stripe", "polar"];

/** Whether the checkout of this provider can start a free trial */
export function supportsCheckoutTrial(provider: string): boolean {
  return CHECKOUT_TRIAL_PROVIDERS.includes(provider as PaymentProviderName);
}

/** Longest free trial a price can offer, in days */
export const MAX_TRIAL_DAYS = 365;

/**
 * Price data transfer object
 */
export interface PriceDTO {
  id: number;
  interval: PaymentInterval;
  currency: string;
  unitAmount: number;
  taxBehavior: TaxBehavior;
  isActive: boolean;
  /** Free trial a new subscription to this price starts with, in days; null for none */
  trialDays: number | null;
}

/**
 * Product data transfer object (links tier to payment provider product)
 */
export interface ProductDTO {
  id: number;
  tierId: number;
  tier: SubscriptionTierDTO;
  prices: PriceDTO[];
}

/**
 * Billing tier DTO (tier with its prices for display)
 */
export interface BillingTierDTO {
  tier: SubscriptionTierDTO;
  prices: PriceDTO[];
}

/**
 * Result of creating a checkout session
 */
export interface CheckoutSessionDTO {
  sessionId: string;
  url: string;
}

/**
 * Result of creating a customer portal session
 */
export interface CustomerPortalDTO {
  url: string;
}

/**
 * Current billing subscription status
 */
export interface BillingSubscriptionDTO {
  subscription: SubscriptionDTO | null;
  canManage: boolean;
  hasPaymentMethod: boolean;
  /** False once the tenant has had a free trial: its next checkout starts without one */
  trialAvailable: boolean;
}

/**
 * Request to create a checkout session
 */
export interface CreateCheckoutRequest {
  priceId: number;
  tenantId: number;
  discountCode?: string;
}

/**
 * Request to create a customer portal session
 */
export interface CreatePortalRequest {
  tenantId: number;
  returnUrl?: string;
}

/**
 * Admin view of a plugin purchasable price (one-off purchase, e.g. a credit pack).
 * providerPriceId: Stripe/Paddle price ID, LemonSqueezy variant ID, Polar product ID.
 */
export interface PurchasablePriceDTO {
  id: number;
  pluginId: string;
  sku: string;
  displayName: string | null;
  provider: string;
  providerPriceId: string;
  currency: string;
  unitAmount: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string | null;
}
