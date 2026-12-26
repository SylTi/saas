import type { HttpContext } from '@adonisjs/core/http'
import PaymentService from '#services/payment_service'
import logger from '@adonisjs/core/services/logger'
import env from '#start/env'
import SubscriptionTier from '#models/subscription_tier'
import Subscription from '#models/subscription'
import {
  createCheckoutValidator,
  createPortalValidator,
  getSubscriptionValidator,
  cancelSubscriptionValidator,
} from '#validators/payment'
import { BillingRequestError } from '#exceptions/billing_request_error'
import { PaymentProviderConfigError } from '#exceptions/billing_errors'
import { isValidReturnUrl } from '#utils/return_url'
import { ACTIONS } from '#constants/permissions'
import { can } from '#services/rbac_service'
import { serializeTier } from '#services/subscription_tier_serializer'
import { requireTenantAction } from '#services/tenant_authorization'

export { isValidReturnUrl }

export default class PaymentController {
  /**
   * Report a failed billing request. Only the messages of BillingRequestError are written for
   * customers; those of a payment provider can contain account details and are logged instead.
   */
  private reportFailure(
    response: HttpContext['response'],
    error: unknown,
    fallback: { error: string; message: string }
  ): void {
    if (error instanceof BillingRequestError) {
      return response.status(error.status).json({ error: error.type, message: error.message })
    }
    logger.error({ err: error }, fallback.message)
    response.badRequest(fallback)
  }

  /**
   * Get available subscription tiers with prices
   * GET /api/v1/billing/tiers
   */
  async getTiers({ response }: HttpContext): Promise<void> {
    const tiers = await SubscriptionTier.getActiveTiers()
    const products = await PaymentService.getBillingTiers()
    const productsByTierId = new Map(products.map((product) => [product.tierId, product]))

    const data = tiers.map((tier) => {
      const product = productsByTierId.get(tier.id)
      return {
        tier: serializeTier(tier),
        prices:
          product?.prices.map((price) => ({
            id: price.id,
            interval: price.interval,
            currency: price.currency,
            unitAmount: price.unitAmount,
            taxBehavior: price.taxBehavior,
            isActive: price.isActive,
            trialDays: price.trialDays,
          })) ?? [],
      }
    })

    response.json({ data })
  }

  /**
   * Create checkout session for subscription
   * POST /api/v1/billing/checkout
   * Tenant is the billing unit - no user-level subscriptions
   */
  async createCheckout(ctx: HttpContext): Promise<void> {
    const { request, response, auth, tenant } = ctx
    const user = auth.user!
    const { priceId, tenantId, discountCode } = await request.validateUsing(createCheckoutValidator)

    // Verify request tenantId matches the tenant context (set by middleware)
    if (!tenant || tenant.id !== tenantId) {
      return response.badRequest({
        error: 'TenantMismatch',
        message: 'Tenant ID in request does not match X-Tenant-ID header',
      })
    }

    const actor = await requireTenantAction(
      ctx,
      tenantId,
      ACTIONS.SUBSCRIPTION_UPGRADE,
      'Only the owner and admins of the tenant can subscribe'
    )
    if (!actor) return

    const frontendUrl = env.get('FRONTEND_URL', 'http://localhost:3000')
    const successUrl = `${frontendUrl}/billing/success?session_id={CHECKOUT_SESSION_ID}`
    const cancelUrl = `${frontendUrl}/billing/cancel`

    try {
      const paymentService = await PaymentService.create()
      const result = await paymentService.createCheckoutSession({
        tenantId,
        priceId,
        userId: user.id,
        discountCode,
        successUrl,
        cancelUrl,
      })

      response.json({
        data: {
          sessionId: result.sessionId,
          url: result.url,
        },
      })
    } catch (error) {
      this.reportFailure(response, error, {
        error: 'CheckoutError',
        message: 'Failed to create checkout session',
      })
    }
  }

  /**
   * Create customer portal session
   * POST /api/v1/billing/portal
   */
  async createPortal(ctx: HttpContext): Promise<void> {
    const { request, response, auth, tenant } = ctx
    const { returnUrl, tenantId } = await request.validateUsing(createPortalValidator)

    // Verify request tenantId matches the tenant context (set by middleware)
    if (!tenant || tenant.id !== tenantId) {
      return response.badRequest({
        error: 'TenantMismatch',
        message: 'Tenant ID in request does not match X-Tenant-ID header',
      })
    }

    const actor = await requireTenantAction(
      ctx,
      tenantId,
      ACTIONS.BILLING_MANAGE,
      'Only the tenant owner can open the billing portal'
    )
    if (!actor) return

    const frontendUrl = env.get('FRONTEND_URL', 'http://localhost:3000')
    const allowedOrigin = new URL(frontendUrl).origin

    // Validate returnUrl to prevent open redirect attacks
    const finalReturnUrl =
      returnUrl && isValidReturnUrl(returnUrl, allowedOrigin) ? returnUrl : `${frontendUrl}/billing`

    try {
      const paymentService = await PaymentService.create()
      const result = await paymentService.createCustomerPortalSession(
        tenantId,
        finalReturnUrl,
        auth.user!.id
      )

      response.json({
        data: {
          url: result.url,
        },
      })
    } catch (error) {
      this.reportFailure(response, error, {
        error: 'PortalError',
        message: 'Failed to create portal session',
      })
    }
  }

  /**
   * Get current subscription details
   * GET /api/v1/billing/subscription
   */
  async getSubscription({ request, response, tenant, tenantDb }: HttpContext): Promise<void> {
    const { tenantId } = await request.validateUsing(getSubscriptionValidator)

    // Verify request tenantId matches the tenant context (set by middleware)
    if (!tenant || tenant.id !== tenantId) {
      return response.badRequest({
        error: 'TenantMismatch',
        message: 'Tenant ID in request does not match X-Tenant-ID header',
      })
    }

    // Membership already verified by tenant middleware
    const mayManage = can(tenant.membership.role, ACTIONS.BILLING_MANAGE)

    const active = await Subscription.getActiveForTenant(tenantId, tenantDb)
    // An ended trial stays active in the database until the expiry job has run
    const subscription = active?.isExpired() ? null : active
    const canManage = mayManage && (await PaymentService.canManageBilling(tenantId))

    let subscriptionData = null
    if (subscription) {
      subscriptionData = {
        id: subscription.id,
        tenantId: subscription.tenantId,
        tier: {
          id: subscription.tier.id,
          slug: subscription.tier.slug,
          name: subscription.tier.name,
          level: subscription.tier.level,
          maxTeamMembers: subscription.tier.maxTeamMembers,
          priceMonthly: subscription.tier.priceMonthly,
          yearlyDiscountPercent: subscription.tier.yearlyDiscountPercent,
          features: subscription.tier.features,
          isActive: subscription.tier.isActive,
        },
        status: subscription.status,
        startsAt: subscription.startsAt.toISO(),
        expiresAt: subscription.expiresAt?.toISO() ?? null,
        willRenew: subscription.willRenew(),
        willPause: subscription.willPause(),
        providerName: subscription.providerName,
        providerSubscriptionId: subscription.providerSubscriptionId,
        createdAt: subscription.createdAt.toISO(),
        updatedAt: subscription.updatedAt?.toISO() ?? null,
      }
    }

    response.json({
      data: {
        subscription: subscriptionData,
        canManage,
        hasPaymentMethod: canManage,
        trialAvailable: !(await Subscription.hasHadTrial(tenantId, tenantDb)),
      },
    })
  }

  /**
   * Cancel subscription
   * POST /api/v1/billing/cancel
   */
  async cancelSubscription(ctx: HttpContext): Promise<void> {
    const { request, response, tenant } = ctx
    const { tenantId } = await request.validateUsing(cancelSubscriptionValidator)

    // Verify request tenantId matches the tenant context (set by middleware)
    if (!tenant || tenant.id !== tenantId) {
      return response.badRequest({
        error: 'TenantMismatch',
        message: 'Tenant ID in request does not match X-Tenant-ID header',
      })
    }

    const actor = await requireTenantAction(
      ctx,
      tenantId,
      ACTIONS.SUBSCRIPTION_CANCEL,
      'Only the tenant owner can cancel the subscription'
    )
    if (!actor) return

    const failure = { error: 'CancelError', message: 'Failed to cancel subscription' }

    let paymentService: PaymentService
    try {
      paymentService = await PaymentService.create()
    } catch (error) {
      if (!(error instanceof PaymentProviderConfigError)) throw error
      return this.reportFailure(response, error, failure)
    }

    const subscription = await paymentService.getCurrentSubscription(tenantId)

    if (!subscription) {
      return response.badRequest({
        error: 'NoSubscription',
        message: 'No active subscription found',
      })
    }

    if (!subscription.providerSubscriptionId) {
      return response.badRequest({
        error: 'NotManaged',
        message: 'Subscription is not managed by payment provider',
      })
    }

    try {
      await paymentService.cancelSubscription(subscription)
      response.json({
        data: null,
        message: subscription.expiresAt
          ? `Your subscription will not renew. You keep access until ${subscription.expiresAt.toISODate()}.`
          : 'Your subscription will not renew. You keep access until the end of the paid period.',
      })
    } catch (error) {
      this.reportFailure(response, error, failure)
    }
  }
}
