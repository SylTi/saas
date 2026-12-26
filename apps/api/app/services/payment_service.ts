import type {
  PaymentProvider,
  CheckoutDiscount,
  CheckoutSessionResult,
  CustomerPortalResult,
  WebhookResult,
  TenantInfo,
} from '#services/types/payment_provider'
import type PluginPurchasablePrice from '#models/plugin_purchasable_price'
import { buildPurchaseMetadata } from '#services/plugin_purchases/purchase_metadata'
import {
  configuredPaymentProvider,
  createPaymentProvider,
} from '#services/providers/payment_provider_factory'
import { buildDiscountMetadata } from '#services/providers/checkout_discount'
import DiscountCodeService from '#services/discount_code_service'
import { BillingRequestError } from '#exceptions/billing_request_error'
import Tenant from '#models/tenant'
import Price from '#models/price'
import Product from '#models/product'
import PaymentCustomer from '#models/payment_customer'
import Subscription from '#models/subscription'
import { systemOps } from '#services/system_operation_service'
import { supportsCheckoutTrial } from '@saas/shared'

interface CheckoutInput {
  tenantId: number
  priceId: number
  /** Who starts the checkout */
  userId: number
  discountCode?: string
  successUrl: string
  cancelUrl: string
}

export default class PaymentService {
  private provider: PaymentProvider

  constructor(provider: PaymentProvider) {
    this.provider = provider
  }

  /**
   * Create a PaymentService with the configured provider from env.
   * Uses dynamic import so only the active SDK is loaded.
   */
  static async create(provider?: PaymentProvider): Promise<PaymentService> {
    const resolved = provider ?? (await createPaymentProvider())
    return new PaymentService(resolved)
  }

  /**
   * Get the current provider name
   */
  get providerName(): string {
    return this.provider.name
  }

  /**
   * Get all billing tiers with prices
   */
  static async getBillingTiers(): Promise<Product[]> {
    return Product.getProductsWithPrices(configuredPaymentProvider())
  }

  /**
   * Create a checkout session for a tenant
   * Tenant is the billing unit - no user-level subscriptions
   *
   * @throws {BillingRequestError} When the tenant cannot buy this price or use this discount
   */
  async createCheckoutSession(input: CheckoutInput): Promise<CheckoutSessionResult> {
    const { tenantId, priceId, successUrl, cancelUrl } = input
    await this.assertNotAlreadyBilled(tenantId)

    // Get tenant info
    const tenantInfo = await this.getTenantInfo(tenantId)

    // Verify the price and its tier exist and are active
    const price = await Price.query()
      .where('id', priceId)
      .where('provider', this.provider.name)
      .where('isActive', true)
      .preload('product', (query) => {
        query.preload('tier')
      })
      .first()

    if (!price?.product?.tier?.isActive) {
      throw new BillingRequestError('CheckoutError', 'Price not found or inactive')
    }

    const trialDays = await this.resolveTrialDays(tenantId, price)
    return this.provider.createCheckoutSession({
      tenant: tenantInfo,
      priceId,
      successUrl,
      cancelUrl,
      ...(await this.resolveDiscount(input, price)),
      ...(trialDays ? { trialDays } : {}),
    })
  }

  /**
   * Free trial of the checkout, or null for none. A tenant gets only one trial: a tenant that
   * cancels and subscribes again pays from the first day.
   *
   * @throws {BillingRequestError} When the price offers a trial that this provider cannot start
   */
  private async resolveTrialDays(tenantId: number, price: Price): Promise<number | null> {
    if (!price.trialDays) return null
    // The admin routes refuse such prices; one written another way must not charge customers
    // who were promised a trial
    if (!supportsCheckoutTrial(this.provider.name)) {
      throw new BillingRequestError(
        'CheckoutError',
        'This plan offers a free trial that the payment provider cannot start'
      )
    }
    const hasHadTrial = await systemOps.withTenantContext(tenantId, (trx) =>
      Subscription.hasHadTrial(tenantId, trx)
    )
    return hasHadTrial ? null : price.trialDays
  }

  /**
   * A second checkout would bill the tenant twice. Tenants on the free tier, on a trial or on a
   * tier granted by an administrator have no provider subscription and can buy one.
   */
  private async assertNotAlreadyBilled(tenantId: number): Promise<void> {
    const subscription = await this.getCurrentSubscription(tenantId)
    if (subscription?.isProviderManaged() && subscription.tier.slug !== 'free') {
      throw new BillingRequestError(
        'SubscriptionConflict',
        'This workspace already has a paid subscription. Use the billing portal to change it.',
        409
      )
    }
  }

  /**
   * Validate the discount code and describe it to the provider. Its use is recorded by the
   * webhook that confirms the payment, which reads the metadata.
   */
  private async resolveDiscount(
    { discountCode: code, tenantId, priceId, userId }: CheckoutInput,
    price: Price
  ): Promise<{ discount?: CheckoutDiscount; metadata?: Record<string, string> }> {
    if (!code) return {}

    const result = await new DiscountCodeService().validateCode(code, priceId, tenantId)
    const { discountCode, discountApplied } = result
    if (!result.valid || !discountCode) {
      throw new BillingRequestError(
        'InvalidDiscountCode',
        result.message ?? 'Invalid discount code'
      )
    }

    const amount = Math.round(discountApplied)
    if (amount <= 0) return {}
    const type = discountCode.discountType
    return {
      discount: {
        code: discountCode.code,
        type,
        value: type === 'percent' ? Number(discountCode.discountValue) : amount,
        currency: price.currency.toLowerCase(),
      },
      metadata: buildDiscountMetadata(discountCode.id, userId),
    }
  }

  /**
   * Create a one-off purchase checkout for a plugin purchasable price
   */
  async createPurchaseCheckout(input: {
    tenantId: number
    price: PluginPurchasablePrice
    purchasedByUserId: number | null
    successUrl: string
    cancelUrl: string
  }): Promise<CheckoutSessionResult> {
    if (input.price.provider !== this.provider.name || !input.price.isActive) {
      throw new Error('Purchasable price is not active for the configured payment provider')
    }

    const tenantInfo = await this.getTenantInfo(input.tenantId)
    return this.provider.createPurchaseCheckout({
      tenant: tenantInfo,
      providerPriceId: input.price.providerPriceId,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
      metadata: buildPurchaseMetadata({
        tenantId: input.tenantId,
        purchasablePriceId: input.price.id,
        purchasedByUserId: input.purchasedByUserId,
      }),
    })
  }

  /**
   * Create a customer portal session for a tenant
   *
   * @param userId - Who opens the portal
   * @throws {BillingRequestError} When this user may not open the portal of this tenant
   */
  async createCustomerPortalSession(
    tenantId: number,
    returnUrl: string,
    userId: number
  ): Promise<CustomerPortalResult> {
    // Check if tenant has a payment customer
    const paymentCustomer = await PaymentCustomer.findByTenant(tenantId, this.provider.name)

    if (!paymentCustomer) {
      throw new BillingRequestError(
        'PortalError',
        'No billing account found. Please subscribe first.'
      )
    }
    await this.assertCanOpenPortal(paymentCustomer, userId)

    // Get tenant info
    const tenantInfo = await this.getTenantInfo(tenantId)

    return this.provider.createCustomerPortalSession({
      tenant: tenantInfo,
      returnUrl,
    })
  }

  /**
   * Tenants of one owner can share a provider customer, and the portal of that customer shows the
   * invoices and subscriptions of all of them. Only somebody who owns them all may open it.
   */
  private async assertCanOpenPortal(customer: PaymentCustomer, userId: number): Promise<void> {
    const linkedCustomers = await systemOps.withSystemContext(async (trx) =>
      PaymentCustomer.query({ client: trx })
        .where('provider', customer.provider)
        .where('providerCustomerId', customer.providerCustomerId)
        .preload('tenant')
    )
    if (linkedCustomers.length <= 1) return
    if (linkedCustomers.some(({ tenant }) => tenant?.ownerId !== userId)) {
      throw new BillingRequestError(
        'PortalError',
        'This billing account is shared with other workspaces. Only the owner of all of them can open the billing portal.'
      )
    }
  }

  /**
   * Process a webhook
   */
  async processWebhook(rawPayload: string, signature: string): Promise<WebhookResult> {
    // Verify signature first
    if (!this.provider.verifyWebhookSignature(rawPayload, signature)) {
      throw new Error('Invalid webhook signature')
    }

    return this.provider.handleWebhook({
      id: '', // Will be extracted from payload
      type: '', // Will be extracted from payload
      data: {},
      rawPayload,
      signature,
    })
  }

  /**
   * Cancel a subscription. Succeeds when it is already cancelled at the provider, where
   * customers can also cancel by themselves.
   */
  async cancelSubscription(subscription: Subscription): Promise<void> {
    if (!subscription.providerSubscriptionId || subscription.providerName !== this.provider.name) {
      throw new BillingRequestError(
        'CancelError',
        'Subscription is not managed by this payment provider'
      )
    }

    // Cancel at the provider
    try {
      await this.provider.cancelSubscription(subscription.providerSubscriptionId)
    } catch (error) {
      if (!(await this.isAlreadyCancelled(subscription.providerSubscriptionId))) {
        throw error
      }
    }

    // The webhook reports the end; until it arrives, the subscription must not look renewable
    await systemOps.withTenantContext(subscription.tenantId, async (trx) => {
      await Subscription.query({ client: trx })
        .where('id', subscription.id)
        .update({ cancelAtPeriodEnd: true, pauseAtPeriodEnd: false })
    })
  }

  private async isAlreadyCancelled(providerSubscriptionId: string): Promise<boolean> {
    try {
      return await this.provider.isSubscriptionCancelled(providerSubscriptionId)
    } catch {
      return false // The error of the cancellation is the one worth reporting
    }
  }

  /**
   * Get current subscription for a tenant
   *
   * Sets the RLS context of the tenant because this service may be called from
   * contexts without one (webhooks, background jobs).
   */
  async getCurrentSubscription(tenantId: number): Promise<Subscription | null> {
    return systemOps.withTenantContext(tenantId, async (trx) => {
      return Subscription.getActiveForTenant(tenantId, trx)
    })
  }

  /**
   * Check if tenant can manage billing
   */
  static async canManageBilling(tenantId: number): Promise<boolean> {
    const paymentCustomer = await PaymentCustomer.findByTenant(
      tenantId,
      configuredPaymentProvider()
    )
    return paymentCustomer !== null
  }

  /**
   * Get tenant info for payment operations
   */
  private async getTenantInfo(tenantId: number): Promise<TenantInfo> {
    const tenant = await Tenant.query().where('id', tenantId).preload('owner').firstOrFail()

    // Use the owner's email for billing
    if (!tenant.owner) {
      throw new Error(
        `Tenant ${tenant.id} has no owner. This is a data integrity issue that must be resolved.`
      )
    }

    return {
      tenantId: tenant.id,
      email: tenant.owner.email,
      name: tenant.name,
    }
  }
}
