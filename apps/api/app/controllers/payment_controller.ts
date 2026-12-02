import type { HttpContext } from '@adonisjs/core/http'
import PaymentService from '#services/payment_service'
import DiscountCodeService from '#services/discount_code_service'
import env from '#start/env'
import DiscountCode from '#models/discount_code'
import SubscriptionTier from '#models/subscription_tier'
import Product from '#models/product'
import {
  createCheckoutValidator,
  createPortalValidator,
  getSubscriptionValidator,
  cancelSubscriptionValidator,
} from '#validators/payment'
import { isDiscountCodeLimitReachedError } from '#exceptions/billing_errors'
import { isValidReturnUrl } from '#utils/return_url'

export { isValidReturnUrl }

export default class PaymentController {
  /**
   * Get available subscription tiers with prices
   * GET /api/v1/billing/tiers
   */
  async getTiers({ response }: HttpContext): Promise<void> {
    const paymentService = await PaymentService.create()
    const provider = paymentService.providerName
    const tiers = await SubscriptionTier.getActiveTiers()
    const products = await Product.getProductsWithPrices(provider)
    const productsByTierId = new Map(products.map((product) => [product.tierId, product]))

    const data = tiers.map((tier) => {
      const product = productsByTierId.get(tier.id)
      return {
        tier: {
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
        },
        prices:
          product?.prices.map((price) => ({
            id: price.id,
            interval: price.interval,
            currency: price.currency,
            unitAmount: price.unitAmount,
            taxBehavior: price.taxBehavior,
            isActive: price.isActive,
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
  async createCheckout({ request, response, auth, tenant, tenantDb }: HttpContext): Promise<void> {
    const user = auth.user!
    const { priceId, tenantId, discountCode } = await request.validateUsing(createCheckoutValidator)

    // Verify request tenantId matches the tenant context (set by middleware)
    if (!tenant || tenant.id !== tenantId) {
      return response.badRequest({
        error: 'TenantMismatch',
        message: 'Tenant ID in request does not match X-Tenant-ID header',
      })
    }

    // Membership already verified by tenant middleware; check admin role
    if (tenant.membership.role !== 'owner' && tenant.membership.role !== 'admin') {
      return response.forbidden({
        error: 'Forbidden',
        message: 'Only tenant admins can manage billing',
      })
    }

    // Validate discount code if provided
    let validatedDiscountCode: DiscountCode | null = null
    if (discountCode) {
      const discountCodeService = new DiscountCodeService()
      const validationResult = await discountCodeService.validateCode(
        discountCode,
        priceId,
        tenantId
      )
      if (!validationResult.valid) {
        return response.badRequest({
          error: 'InvalidDiscountCode',
          message: validationResult.message ?? 'Invalid discount code',
        })
      }
      validatedDiscountCode = validationResult.discountCode ?? null
    }

    const frontendUrl = env.get('FRONTEND_URL', 'http://localhost:3000')
    const successUrl = `${frontendUrl}/billing/success?session_id={CHECKOUT_SESSION_ID}`
    const cancelUrl = `${frontendUrl}/billing/cancel`

    try {
      const paymentService = await PaymentService.create()
      const result = await paymentService.createCheckoutSession(
        tenantId,
        priceId,
        successUrl,
        cancelUrl
      )

      // Record discount code usage if one was applied (atomic with race condition protection)
      // Pass tenantDb transaction for RLS context
      if (validatedDiscountCode) {
        const discountCodeService = new DiscountCodeService()
        await discountCodeService.recordUsage(
          validatedDiscountCode.id,
          tenantId,
          user.id,
          result.sessionId,
          tenantDb
        )
      }

      response.json({
        data: {
          sessionId: result.sessionId,
          url: result.url,
        },
      })
    } catch (error) {
      // Handle discount code limit reached (race condition protection)
      if (isDiscountCodeLimitReachedError(error)) {
        return response.badRequest({
          error: 'DiscountCodeLimitReached',
          message: error.message,
        })
      }
      response.badRequest({
        error: 'CheckoutError',
        message: error instanceof Error ? error.message : 'Failed to create checkout session',
      })
    }
  }

  /**
   * Create customer portal session
   * POST /api/v1/billing/portal
   */
  async createPortal({ request, response, tenant }: HttpContext): Promise<void> {
    const { returnUrl, tenantId } = await request.validateUsing(createPortalValidator)

    // Verify request tenantId matches the tenant context (set by middleware)
    if (!tenant || tenant.id !== tenantId) {
      return response.badRequest({
        error: 'TenantMismatch',
        message: 'Tenant ID in request does not match X-Tenant-ID header',
      })
    }

    // Membership already verified by tenant middleware; check admin role
    if (tenant.membership.role !== 'owner' && tenant.membership.role !== 'admin') {
      return response.forbidden({
        error: 'Forbidden',
        message: 'Only tenant admins can manage billing',
      })
    }

    const frontendUrl = env.get('FRONTEND_URL', 'http://localhost:3000')
    const allowedOrigin = new URL(frontendUrl).origin

    // Validate returnUrl to prevent open redirect attacks
    const finalReturnUrl =
      returnUrl && isValidReturnUrl(returnUrl, allowedOrigin) ? returnUrl : `${frontendUrl}/billing`

    try {
      const paymentService = await PaymentService.create()
      const result = await paymentService.createCustomerPortalSession(tenantId, finalReturnUrl)

      response.json({
        data: {
          url: result.url,
        },
      })
    } catch (error) {
      response.badRequest({
        error: 'PortalError',
        message: error instanceof Error ? error.message : 'Failed to create portal session',
      })
    }
  }

  /**
   * Get current subscription details
   * GET /api/v1/billing/subscription
   */
  async getSubscription({ request, response, tenant }: HttpContext): Promise<void> {
    const { tenantId } = await request.validateUsing(getSubscriptionValidator)

    // Verify request tenantId matches the tenant context (set by middleware)
    if (!tenant || tenant.id !== tenantId) {
      return response.badRequest({
        error: 'TenantMismatch',
        message: 'Tenant ID in request does not match X-Tenant-ID header',
      })
    }

    // Membership already verified by tenant middleware
    const isAdmin = tenant.membership.role === 'owner' || tenant.membership.role === 'admin'

    const paymentService = await PaymentService.create()
    const subscription = await paymentService.getCurrentSubscription(tenantId)
    const canManage = isAdmin && (await paymentService.canManageBilling(tenantId))

    let subscriptionData = null
    if (subscription) {
      await subscription.load('tier')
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
      },
    })
  }

  /**
   * Cancel subscription
   * POST /api/v1/billing/cancel
   */
  async cancelSubscription({ request, response, tenant }: HttpContext): Promise<void> {
    const { tenantId } = await request.validateUsing(cancelSubscriptionValidator)

    // Verify request tenantId matches the tenant context (set by middleware)
    if (!tenant || tenant.id !== tenantId) {
      return response.badRequest({
        error: 'TenantMismatch',
        message: 'Tenant ID in request does not match X-Tenant-ID header',
      })
    }

    // Membership already verified by tenant middleware; check admin role
    if (tenant.membership.role !== 'owner' && tenant.membership.role !== 'admin') {
      return response.forbidden({
        error: 'Forbidden',
        message: 'Only tenant admins can cancel subscriptions',
      })
    }

    const paymentService = await PaymentService.create()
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
        message: 'Subscription cancellation initiated',
      })
    } catch (error) {
      response.badRequest({
        error: 'CancelError',
        message: error instanceof Error ? error.message : 'Failed to cancel subscription',
      })
    }
  }
}
