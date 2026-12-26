import type { HttpContext } from '@adonisjs/core/http'
import { DateTime } from 'luxon'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import User from '#models/user'
import LoginHistory from '#models/login_history'
import Tenant from '#models/tenant'
import Subscription from '#models/subscription'
import SubscriptionTier, { FREE_TIER_SLUG } from '#models/subscription_tier'
import Product from '#models/product'
import Price from '#models/price'
import SubscriptionService, { TierNotAssignableError } from '#services/subscription_service'
import {
  paginationValidator,
  updateUserTierValidator,
  updateTenantTierValidator,
  updateTenantQuotasValidator,
  createProductValidator,
  updateProductValidator,
  listPricesValidator,
  createPriceValidator,
  updatePriceValidator,
} from '#validators/admin'
import { AuditContext } from '#services/audit_context'
import { AUDIT_EVENT_TYPES } from '#constants/audit_events'
import { tenantQuotaService } from '#services/tenant_quota_service'
import {
  userDeletionService,
  UserDeletionBlockedError,
  type DeletedTenant,
} from '#services/user_deletion_service'
import { hookRegistry } from '@saas/plugins-core'
import { supportsCheckoutTrial } from '@saas/shared'
import { systemOps } from '#services/system_operation_service'
import { isUniqueViolation } from '#utils/database_errors'

const PRODUCT_CONFLICT = {
  error: 'ConflictError',
  message: 'A product already exists for this provider product ID, or for this tier and provider',
}
const PRICE_CONFLICT = {
  error: 'ConflictError',
  message: 'A price with this provider price ID already exists',
}

/**
 * Refuse a trial that the checkout of the provider cannot start, rather than charge customers
 * who were promised one
 */
function trialNotSupported(
  provider: string,
  trialDays: number | null | undefined
): { error: string; message: string } | null {
  if (!trialDays || supportsCheckoutTrial(provider)) return null
  return {
    error: 'TrialNotSupported',
    message: `The ${provider} checkout cannot start a free trial. Configure the trial on the price in ${provider} instead, and leave the trial length empty here.`,
  }
}

/**
 * Write a row whose provider id must be unique. The database decides, so that two simultaneous
 * requests cannot both pass, and only this write is rolled back when it refuses.
 *
 * @returns null when another row has the same unique values
 */
async function writeUnlessDuplicate<T>(
  write: (trx: TransactionClientContract) => Promise<T>
): Promise<T | null> {
  try {
    return await systemOps.withSystemContext(write)
  } catch (error) {
    if (isUniqueViolation(error)) return null
    throw error
  }
}

/** Describe a product whose tier is loaded */
function serializeProduct(product: Product): Record<string, unknown> {
  return {
    id: product.id,
    tierId: product.tierId,
    tierSlug: product.tier.slug,
    tierName: product.tier.name,
    provider: product.provider,
    providerProductId: product.providerProductId,
  }
}

/** Describe a price whose product and tier are loaded */
function serializePrice(price: Price): Record<string, unknown> {
  return {
    id: price.id,
    productId: price.productId,
    tierSlug: price.product.tier.slug,
    tierName: price.product.tier.name,
    provider: price.provider,
    providerPriceId: price.providerPriceId,
    interval: price.interval,
    currency: price.currency,
    unitAmount: price.unitAmount,
    taxBehavior: price.taxBehavior,
    isActive: price.isActive,
    trialDays: price.trialDays,
  }
}

export default class AdminController {
  /**
   * Get admin dashboard statistics
   */
  async getStats({ response }: HttpContext): Promise<void> {
    const totalUsers = await User.query().count('* as total')
    const verifiedUsers = await User.query().where('emailVerified', true).count('* as total')
    const mfaEnabledUsers = await User.query().where('mfaEnabled', true).count('* as total')

    const now = DateTime.now()
    const thirtyDaysAgo = now.minus({ days: 30 })
    const sevenDaysAgo = now.minus({ days: 7 })

    const newUsersThisMonth = await User.query()
      .where('createdAt', '>=', thirtyDaysAgo.toSQL())
      .count('* as total')

    const activeSessionsThisWeek = await LoginHistory.query()
      .where('createdAt', '>=', sevenDaysAgo.toSQL())
      .where('success', true)
      .countDistinct('user_id as total')

    const usersByRole = await User.query().select('role').count('* as count').groupBy('role')

    response.json({
      data: {
        totalUsers: Number(totalUsers[0].$extras.total),
        verifiedUsers: Number(verifiedUsers[0].$extras.total),
        mfaEnabledUsers: Number(mfaEnabledUsers[0].$extras.total),
        newUsersThisMonth: Number(newUsersThisMonth[0].$extras.total),
        activeUsersThisWeek: Number(activeSessionsThisWeek[0].$extras.total),
        usersByRole: usersByRole.map((r) => ({
          role: r.role,
          count: Number(r.$extras.count),
        })),
      },
    })
  }

  /**
   * List users with admin details (paginated)
   * GET /api/v1/admin/users?page=1&limit=20
   */
  async listUsers({ request, response }: HttpContext): Promise<void> {
    const { page = 1, limit = 20 } = await request.validateUsing(paginationValidator)

    // Paginated query with preloaded relations
    const usersPaginated = await User.query()
      .select(
        'id',
        'email',
        'fullName',
        'role',
        'currentTenantId',
        'emailVerified',
        'emailVerifiedAt',
        'mfaEnabled',
        'avatarUrl',
        'createdAt',
        'updatedAt'
      )
      .preload('currentTenant')
      .orderBy('createdAt', 'desc')
      .paginate(page, limit)

    // Get all unique tenant IDs from the current page
    const tenantIds = usersPaginated
      .all()
      .map((u) => u.currentTenantId)
      .filter((id): id is number => id !== null)

    // Batch fetch subscriptions for all tenants in one query (avoids N+1)
    const subscriptionMap = await Subscription.getCurrentByTenant(tenantIds)

    const usersData = usersPaginated.all().map((user) => {
      const subscription = user.currentTenantId ? subscriptionMap.get(user.currentTenantId) : null
      return {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        subscriptionTier: subscription?.tier?.slug ?? FREE_TIER_SLUG,
        subscriptionExpiresAt: subscription?.expiresAt?.toISO() ?? null,
        currentTenantId: user.currentTenantId,
        currentTenantName: user.currentTenant?.name ?? null,
        currentTenantType: user.currentTenant?.type ?? null,
        emailVerified: user.emailVerified,
        emailVerifiedAt: user.emailVerifiedAt?.toISO() ?? null,
        mfaEnabled: user.mfaEnabled,
        avatarUrl: user.avatarUrl,
        createdAt: user.createdAt.toISO(),
        updatedAt: user.updatedAt?.toISO() ?? null,
      }
    })

    response.json({
      data: usersData,
      meta: {
        total: usersPaginated.total,
        perPage: usersPaginated.perPage,
        currentPage: usersPaginated.currentPage,
        lastPage: usersPaginated.lastPage,
        firstPage: usersPaginated.firstPage,
      },
    })
  }

  /**
   * Manually verify a user's email
   */
  async verifyUserEmail(ctx: HttpContext): Promise<void> {
    const { params, response } = ctx
    const audit = new AuditContext(ctx)
    const user = await User.findOrFail(params.id)

    if (user.emailVerified) {
      return response.badRequest({
        error: 'ValidationError',
        message: 'User email is already verified',
      })
    }

    user.emailVerified = true
    user.emailVerifiedAt = DateTime.now()
    await user.save()

    // Emit audit event for admin email verification
    audit.emit(AUDIT_EVENT_TYPES.ADMIN_USER_VERIFY_EMAIL, { type: 'user', id: user.id })

    response.json({
      data: {
        id: user.id,
        email: user.email,
        emailVerified: user.emailVerified,
        emailVerifiedAt: user.emailVerifiedAt?.toISO(),
      },
      message: 'User email has been verified successfully',
    })
  }

  /**
   * Manually unverify a user's email (for testing purposes)
   */
  async unverifyUserEmail(ctx: HttpContext): Promise<void> {
    const { params, response } = ctx
    const audit = new AuditContext(ctx)
    const user = await User.findOrFail(params.id)

    if (!user.emailVerified) {
      return response.badRequest({
        error: 'ValidationError',
        message: 'User email is already unverified',
      })
    }

    user.emailVerified = false
    user.emailVerifiedAt = null
    await user.save()

    // Emit audit event for admin email unverification
    audit.emit(AUDIT_EVENT_TYPES.ADMIN_USER_UNVERIFY_EMAIL, { type: 'user', id: user.id })

    response.json({
      data: {
        id: user.id,
        email: user.email,
        emailVerified: user.emailVerified,
        emailVerifiedAt: null,
      },
      message: 'User email has been unverified successfully',
    })
  }

  /**
   * Delete a user and their personal tenants
   */
  async deleteUser(ctx: HttpContext): Promise<void> {
    const { params, auth, response } = ctx
    const audit = new AuditContext(ctx)
    const user = await User.findOrFail(params.id)
    const currentUser = auth.user!

    if (user.id === currentUser.id) {
      return response.badRequest({
        error: 'ValidationError',
        message: 'You cannot delete your own account from admin panel',
      })
    }

    let deletedTenants: DeletedTenant[]
    try {
      deletedTenants = await userDeletionService.deleteUser(user.id)
    } catch (error) {
      if (error instanceof UserDeletionBlockedError) {
        return response.conflict({ error: 'ConflictError', message: error.message })
      }
      throw error
    }

    audit.emit(
      AUDIT_EVENT_TYPES.ADMIN_USER_DELETE,
      { type: 'user', id: user.id },
      { deletedTenantIds: deletedTenants.map((tenant) => tenant.id) }
    )

    // Emit plugin hook for the personal tenants removed with the user
    for (const tenant of deletedTenants) {
      void hookRegistry.doAction('team:deleted', { tenantId: tenant.id, tenantName: tenant.name })
    }

    response.json({
      message: 'User has been deleted successfully',
    })
  }

  /**
   * Move a tenant to a tier. Answers the request and returns undefined when the tier cannot be
   * assigned; null means that the tenant has no plan now.
   */
  private async assignTier(
    response: HttpContext['response'],
    tenantId: number,
    tierSlug: string,
    expiresAt: DateTime | null
  ): Promise<Subscription | null | undefined> {
    try {
      return await new SubscriptionService().updateTenantSubscription(tenantId, tierSlug, expiresAt)
    } catch (error) {
      if (!(error instanceof TierNotAssignableError)) throw error
      response.badRequest({ error: 'ValidationError', message: error.message })
      return undefined
    }
  }

  /**
   * Update user's current tenant subscription tier (admin override)
   * @deprecated Use updateTenantTier instead - tenant is the billing unit
   */
  async updateUserTier(ctx: HttpContext): Promise<void> {
    const { params, request, response } = ctx
    const audit = new AuditContext(ctx)
    const user = await User.findOrFail(params.id)
    const { subscriptionTier, subscriptionExpiresAt } =
      await request.validateUsing(updateUserTierValidator)

    // User must have a current tenant
    if (!user.currentTenantId) {
      return response.badRequest({
        error: 'ValidationError',
        message: 'User has no current tenant. Create a tenant first.',
      })
    }

    // Parse expiration date
    let expiresAt: DateTime | null = null
    if (subscriptionTier !== FREE_TIER_SLUG && subscriptionExpiresAt) {
      expiresAt = DateTime.fromJSDate(subscriptionExpiresAt)
    }

    const subscription = await this.assignTier(
      response,
      user.currentTenantId,
      subscriptionTier,
      expiresAt
    )
    if (subscription === undefined) return

    // Emit audit event for tier update
    audit.emit(
      AUDIT_EVENT_TYPES.ADMIN_TIER_UPDATE,
      { type: 'tenant', id: user.currentTenantId },
      { newTier: subscriptionTier, source: 'updateUserTier' }
    )

    response.json({
      data: {
        id: user.id,
        email: user.email,
        tenantId: user.currentTenantId,
        subscriptionTier,
        subscriptionExpiresAt: subscription?.expiresAt?.toISO() ?? null,
      },
      message: 'User tenant subscription tier has been updated successfully',
    })
  }

  /**
   * List all tenants with admin details (paginated)
   * GET /api/v1/admin/tenants?page=1&limit=20
   */
  async listTenants({ request, response }: HttpContext): Promise<void> {
    const { page = 1, limit = 20 } = await request.validateUsing(paginationValidator)

    // Paginated query with preloaded relations
    const tenantsPaginated = await Tenant.query()
      .preload('owner')
      .withCount('memberships', (q) => q.as('memberCount'))
      .orderBy('createdAt', 'desc')
      .paginate(page, limit)

    // Get all tenant IDs from the current page
    const tenantIds = tenantsPaginated.all().map((t) => t.id)

    // Batch fetch active subscriptions for all tenants in one query (avoids N+1)
    const subscriptionMap = await Subscription.getCurrentByTenant(tenantIds)

    const defaultTier = await SubscriptionTier.getDefaultTier()
    const tenantsData = tenantsPaginated.all().map((tenant) => {
      const subscription = subscriptionMap.get(tenant.id)
      return {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        type: tenant.type,
        subscriptionTier: subscription?.tier?.slug ?? defaultTier.slug,
        subscriptionTierName: subscription?.tier?.name ?? defaultTier.name,
        subscriptionExpiresAt: subscription?.expiresAt?.toISO() ?? null,
        ownerId: tenant.ownerId,
        ownerEmail: tenant.owner?.email ?? null,
        memberCount: Number(tenant.$extras.memberCount) || 0,
        maxMembers: tenant.maxMembers,
        quotaOverrides: tenant.quotaOverrides ?? {},
        balance: tenant.balance ?? 0,
        balanceCurrency: tenant.balanceCurrency ?? 'usd',
        createdAt: tenant.createdAt.toISO(),
        updatedAt: tenant.updatedAt?.toISO() ?? null,
      }
    })

    response.json({
      data: tenantsData,
      meta: {
        total: tenantsPaginated.total,
        perPage: tenantsPaginated.perPage,
        currentPage: tenantsPaginated.currentPage,
        lastPage: tenantsPaginated.lastPage,
        firstPage: tenantsPaginated.firstPage,
      },
    })
  }

  /**
   * Update tenant's subscription tier (tenant is the billing unit)
   */
  async updateTenantTier(ctx: HttpContext): Promise<void> {
    const { params, request, response } = ctx
    const audit = new AuditContext(ctx)
    const tenant = await Tenant.findOrFail(params.id)
    const { subscriptionTier, subscriptionExpiresAt } =
      await request.validateUsing(updateTenantTierValidator)

    // Parse expiration date
    let expiresAt: DateTime | null = null
    if (subscriptionTier !== FREE_TIER_SLUG && subscriptionExpiresAt) {
      expiresAt = DateTime.fromJSDate(subscriptionExpiresAt)
    }

    const subscription = await this.assignTier(response, tenant.id, subscriptionTier, expiresAt)
    if (subscription === undefined) return

    // Emit audit event for tier update
    audit.emit(
      AUDIT_EVENT_TYPES.ADMIN_TIER_UPDATE,
      { type: 'tenant', id: tenant.id },
      { newTier: subscriptionTier, source: 'updateTenantTier' }
    )

    response.json({
      data: {
        id: tenant.id,
        name: tenant.name,
        subscriptionTier,
        subscriptionExpiresAt: subscription?.expiresAt?.toISO() ?? null,
      },
      message: 'Tenant subscription tier has been updated successfully',
    })
  }

  /**
   * Get tenant quota settings and effective limits (admin)
   */
  async getTenantQuotas({ params, response }: HttpContext): Promise<void> {
    const tenant = await Tenant.findOrFail(params.id)
    const effectiveLimits = await tenantQuotaService.getEffectiveLimits(tenant)

    response.json({
      data: {
        tenantId: tenant.id,
        maxMembers: tenant.maxMembers,
        quotaOverrides: tenant.quotaOverrides ?? {},
        effectiveLimits: {
          members: effectiveLimits.members,
          pendingInvitations: effectiveLimits.pendingInvitations,
          authTokensPerTenant: effectiveLimits.authTokensPerTenant,
          authTokensPerUser: effectiveLimits.authTokensPerUser,
        },
      },
    })
  }

  /**
   * Update tenant quota settings (admin)
   */
  async updateTenantQuotas(ctx: HttpContext): Promise<void> {
    const { params, request, response } = ctx
    const audit = new AuditContext(ctx)
    const tenant = await Tenant.findOrFail(params.id)
    const payload = await request.validateUsing(updateTenantQuotasValidator)

    tenantQuotaService.applyQuotaUpdates(tenant, payload)
    await tenant.save()

    const effectiveLimits = await tenantQuotaService.getEffectiveLimits(tenant)

    audit.emit(
      AUDIT_EVENT_TYPES.TENANT_UPDATE,
      { type: 'tenant', id: tenant.id },
      {
        source: 'admin.updateTenantQuotas',
        updatedFields: Object.keys(payload),
      }
    )

    response.json({
      data: {
        tenantId: tenant.id,
        maxMembers: tenant.maxMembers,
        quotaOverrides: tenant.quotaOverrides ?? {},
        effectiveLimits: {
          members: effectiveLimits.members,
          pendingInvitations: effectiveLimits.pendingInvitations,
          authTokensPerTenant: effectiveLimits.authTokensPerTenant,
          authTokensPerUser: effectiveLimits.authTokensPerUser,
        },
      },
      message: 'Tenant quotas updated successfully',
    })
  }

  // ==========================================
  // Product Management (Tier <-> Stripe Product)
  // ==========================================

  /**
   * List all products with their prices
   */
  async listProducts({ response }: HttpContext): Promise<void> {
    const products = await Product.query()
      .preload('tier')
      .preload('prices')
      .orderBy('tierId', 'asc')

    response.json({
      data: products.map((product) => ({
        ...serializeProduct(product),
        prices: product.prices.map((price) => ({
          id: price.id,
          interval: price.interval,
          currency: price.currency,
          unitAmount: price.unitAmount,
          taxBehavior: price.taxBehavior,
          isActive: price.isActive,
          trialDays: price.trialDays,
          providerPriceId: price.providerPriceId,
        })),
        createdAt: product.createdAt.toISO(),
        updatedAt: product.updatedAt?.toISO() ?? null,
      })),
    })
  }

  /**
   * Create a new product (link tier to Stripe product)
   */
  async createProduct({ request, response }: HttpContext): Promise<void> {
    const { tierId, provider, providerProductId } =
      await request.validateUsing(createProductValidator)

    // Check if tier exists
    const tier = await SubscriptionTier.find(tierId)
    if (!tier) {
      return response.notFound({
        error: 'NotFoundError',
        message: 'Tier not found',
      })
    }

    // Check if product already exists for this tier and provider
    const existing = await Product.findByTierAndProvider(tierId, provider)
    if (existing) {
      return response.conflict({
        error: 'ConflictError',
        message: 'A product already exists for this tier and provider',
      })
    }

    const product = await writeUnlessDuplicate(async (trx) => {
      const created = await Product.create({ tierId, provider, providerProductId }, { client: trx })
      await created.load('tier')
      return created
    })
    if (!product) {
      return response.conflict(PRODUCT_CONFLICT)
    }

    response.created({
      data: serializeProduct(product),
      message: 'Product created successfully',
    })
  }

  /**
   * Update a product
   */
  async updateProduct({ params, request, response }: HttpContext): Promise<void> {
    const product = await Product.findOrFail(params.id)
    const { providerProductId } = await request.validateUsing(updateProductValidator)

    if (providerProductId !== undefined) {
      product.providerProductId = providerProductId
    }

    const saved = await writeUnlessDuplicate(async (trx) => {
      await product.useTransaction(trx).save()
      await product.load('tier')
      return product
    })
    if (!saved) {
      return response.conflict(PRODUCT_CONFLICT)
    }

    response.json({
      data: serializeProduct(product),
      message: 'Product updated successfully',
    })
  }

  /**
   * Delete a product
   */
  async deleteProduct({ params, response }: HttpContext): Promise<void> {
    const product = await Product.findOrFail(params.id)

    // This will cascade delete associated prices
    await product.delete()

    response.json({
      message: 'Product and associated prices deleted successfully',
    })
  }

  // ==========================================
  // Price Management
  // ==========================================

  /**
   * List all prices
   */
  async listPrices({ request, response }: HttpContext): Promise<void> {
    const { productId } = await request.validateUsing(listPricesValidator)

    let query = Price.query().preload('product', (q) => q.preload('tier'))

    if (productId) {
      query = query.where('productId', productId)
    }

    const prices = await query.orderBy('productId', 'asc').orderBy('interval', 'asc')

    response.json({
      data: prices.map((price) => ({
        ...serializePrice(price),
        createdAt: price.createdAt.toISO(),
        updatedAt: price.updatedAt?.toISO() ?? null,
      })),
    })
  }

  /**
   * Create a new price
   */
  async createPrice({ request, response }: HttpContext): Promise<void> {
    const data = await request.validateUsing(createPriceValidator)

    // Check if product exists
    const product = await Product.find(data.productId)
    if (!product) {
      return response.notFound({
        error: 'NotFoundError',
        message: 'Product not found',
      })
    }

    if (product.provider !== data.provider) {
      return response.badRequest({
        error: 'ProviderMismatch',
        message: 'Price provider must match the product provider',
      })
    }

    const unsupportedTrial = trialNotSupported(data.provider, data.trialDays)
    if (unsupportedTrial) {
      return response.badRequest(unsupportedTrial)
    }

    const price = await writeUnlessDuplicate(async (trx) => {
      const created = await Price.create(
        {
          productId: data.productId,
          provider: data.provider,
          providerPriceId: data.providerPriceId,
          interval: data.interval,
          currency: data.currency.toLowerCase(),
          unitAmount: data.unitAmount,
          taxBehavior: data.taxBehavior ?? 'exclusive',
          isActive: data.isActive ?? true,
          trialDays: data.trialDays ?? null,
        },
        { client: trx }
      )
      await created.load('product', (q) => q.preload('tier'))
      return created
    })
    if (!price) {
      return response.conflict(PRICE_CONFLICT)
    }

    response.created({
      data: serializePrice(price),
      message: 'Price created successfully',
    })
  }

  /**
   * Update a price
   */
  async updatePrice({ params, request, response }: HttpContext): Promise<void> {
    const price = await Price.findOrFail(params.id)
    const data = await request.validateUsing(updatePriceValidator)

    const unsupportedTrial = trialNotSupported(price.provider, data.trialDays)
    if (unsupportedTrial) {
      return response.badRequest(unsupportedTrial)
    }

    // Note: interval and currency should not be changed after creation
    if (data.providerPriceId !== undefined) price.providerPriceId = data.providerPriceId
    if (data.unitAmount !== undefined) price.unitAmount = data.unitAmount
    if (data.taxBehavior !== undefined) price.taxBehavior = data.taxBehavior
    if (data.isActive !== undefined) price.isActive = data.isActive
    if (data.trialDays !== undefined) price.trialDays = data.trialDays

    const saved = await writeUnlessDuplicate(async (trx) => {
      await price.useTransaction(trx).save()
      await price.load('product', (q) => q.preload('tier'))
      return price
    })
    if (!saved) {
      return response.conflict(PRICE_CONFLICT)
    }

    response.json({
      data: serializePrice(price),
      message: 'Price updated successfully',
    })
  }

  /**
   * Delete a price
   */
  async deletePrice({ params, response }: HttpContext): Promise<void> {
    const price = await Price.findOrFail(params.id)
    await price.delete()

    response.json({
      message: 'Price deleted successfully',
    })
  }
}
