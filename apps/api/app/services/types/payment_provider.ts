/**
 * Information about the tenant initiating a payment action
 * Tenant is the billing unit - no user-level subscriptions
 */
export interface TenantInfo {
  tenantId: number
  email: string
  name?: string
}

/**
 * Discount on the first payment of a subscription. Providers that cannot apply it must refuse
 * the checkout: the customer would otherwise pay the full price without knowing.
 */
export interface CheckoutDiscount {
  /** Our discount code, as shown to the customer */
  code: string
  type: 'percent' | 'fixed'
  /** A percentage, or an amount in the smallest unit of the currency */
  value: number
  /** Currency of the price, lower case */
  currency: string
}

/**
 * Parameters for creating a checkout session
 */
export interface CheckoutSessionParams {
  tenant: TenantInfo
  priceId: number
  successUrl: string
  cancelUrl: string
  /** Echoed back by the webhook that reports the payment */
  metadata?: Record<string, string>
  discount?: CheckoutDiscount
  /**
   * Free trial to start the subscription with, in days. Only set for providers listed in
   * CHECKOUT_TRIAL_PROVIDERS, and only for tenants that never had one.
   */
  trialDays?: number
}

/**
 * Parameters for a one-off purchase checkout (plugin purchasables)
 */
export interface PurchaseCheckoutParams {
  tenant: TenantInfo
  /** Stripe/Paddle price ID, LemonSqueezy variant ID, Polar product ID */
  providerPriceId: string
  successUrl: string
  cancelUrl: string
  /** Purchase marker metadata; must be echoed back by the provider webhook */
  metadata: Record<string, string>
}

/**
 * Result of creating a checkout session
 */
export interface CheckoutSessionResult {
  sessionId: string
  url: string
}

/**
 * Parameters for creating a customer portal session
 */
export interface CustomerPortalParams {
  tenant: TenantInfo
  returnUrl: string
}

/**
 * Result of creating a customer portal session
 */
export interface CustomerPortalResult {
  url: string
}

/**
 * Webhook event data from the payment provider
 */
export interface WebhookEvent {
  id: string
  type: string
  data: Record<string, unknown>
  rawPayload: string
  signature: string
}

/**
 * Result of processing a webhook event
 */
export interface WebhookResult {
  processed: boolean
  eventType: string
  message?: string
}

/**
 * Payment provider interface
 * All payment providers must implement this interface
 */
export interface PaymentProvider {
  /**
   * The name of the payment provider (e.g., 'stripe')
   */
  readonly name: string

  /**
   * Create a checkout session for a subscription
   */
  createCheckoutSession(params: CheckoutSessionParams): Promise<CheckoutSessionResult>

  /**
   * Create a checkout session for a one-off purchase (no subscription)
   */
  createPurchaseCheckout(params: PurchaseCheckoutParams): Promise<CheckoutSessionResult>

  /**
   * Create a customer portal session for managing billing
   */
  createCustomerPortalSession(params: CustomerPortalParams): Promise<CustomerPortalResult>

  /**
   * Process a webhook event from the payment provider
   */
  handleWebhook(event: WebhookEvent): Promise<WebhookResult>

  /**
   * Verify the signature of a webhook payload
   */
  verifyWebhookSignature(rawPayload: string, signature: string): boolean

  /**
   * Cancel a subscription at the payment provider
   */
  cancelSubscription(providerSubscriptionId: string): Promise<void>

  /**
   * Whether the subscription ended, or will not renew at the payment provider
   */
  isSubscriptionCancelled(providerSubscriptionId: string): Promise<boolean>
}
