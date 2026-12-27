import vine from '@vinejs/vine'
import { MAX_TRIAL_DAYS } from '@saas/shared'
import { includablePlugins } from '#services/subscription_tier_plugins'
import { MAX_DATABASE_ID } from '#utils/route_id'

const paymentProviders = ['stripe', 'paddle', 'lemonsqueezy', 'polar'] as const

const databaseId = vine.number().withoutDecimals().positive().max(MAX_DATABASE_ID)

// Longest values that the columns hold
const tierName = vine.string().trim().minLength(1).maxLength(50)
const providerId = vine.string().minLength(1).maxLength(255)
// Plugins that a tier includes itself, read from the registry when a request is validated
const tierPlugins = vine
  .array(vine.enum(() => includablePlugins().map(({ pluginId }) => pluginId)))
  .distinct()
  .optional()
// Free trial in days; null for none
const trialDays = vine.number().withoutDecimals().min(1).max(MAX_TRIAL_DAYS).nullable().optional()

/**
 * Validator for pagination query params
 */
export const paginationValidator = vine.compile(
  vine.object({
    page: vine.number().min(1).optional(),
    limit: vine.number().min(1).max(100).optional(),
  })
)

/**
 * Validator for updating a user's subscription tier (admin)
 */
export const updateUserTierValidator = vine.compile(
  vine.object({
    subscriptionTier: vine.string().minLength(1),
    subscriptionExpiresAt: vine.date().optional(),
  })
)

/**
 * Validator for updating a tenant's subscription tier (admin)
 */
export const updateTenantTierValidator = vine.compile(
  vine.object({
    subscriptionTier: vine.string().minLength(1),
    subscriptionExpiresAt: vine.date().optional(),
  })
)

/**
 * Validator for updating tenant quota overrides (admin)
 */
export const updateTenantQuotasValidator = vine.compile(
  vine.object({
    maxMembers: vine.number().withoutDecimals().min(1).nullable().optional(),
    maxPendingInvitations: vine.number().withoutDecimals().min(1).nullable().optional(),
    maxAuthTokensPerTenant: vine.number().withoutDecimals().min(1).nullable().optional(),
    maxAuthTokensPerUser: vine.number().withoutDecimals().min(1).nullable().optional(),
  })
)

/**
 * Validator for creating a subscription tier (admin)
 */
export const createTierValidator = vine.compile(
  vine.object({
    slug: vine.string().trim().minLength(1).maxLength(20),
    name: tierName,
    level: vine.number().min(0),
    maxTeamMembers: vine.number().min(1).optional(),
    priceMonthly: vine.number().min(0).optional(),
    yearlyDiscountPercent: vine.number().min(0).max(100).optional(),
    features: vine.object({}).allowUnknownProperties().optional(),
    isActive: vine.boolean().optional(),
    plugins: tierPlugins,
  })
)

/**
 * Validator for updating a subscription tier (admin)
 */
export const updateTierValidator = vine.compile(
  vine.object({
    name: tierName.optional(),
    level: vine.number().min(0).optional(),
    maxTeamMembers: vine.number().min(1).nullable().optional(),
    priceMonthly: vine.number().min(0).nullable().optional(),
    yearlyDiscountPercent: vine.number().min(0).max(100).nullable().optional(),
    features: vine.object({}).allowUnknownProperties().nullable().optional(),
    isActive: vine.boolean().optional(),
    plugins: tierPlugins,
  })
)

/**
 * Validator for creating a product (admin)
 */
export const createProductValidator = vine.compile(
  vine.object({
    tierId: databaseId,
    provider: vine.enum(paymentProviders),
    providerProductId: providerId,
  })
)

/**
 * Validator for updating a product (admin)
 */
export const updateProductValidator = vine.compile(
  vine.object({
    providerProductId: providerId.optional(),
  })
)

/**
 * Validator for listing prices (admin)
 */
export const listPricesValidator = vine.compile(
  vine.object({
    productId: databaseId.optional(),
  })
)

/**
 * Validator for creating a price (admin)
 */
export const createPriceValidator = vine.compile(
  vine.object({
    productId: databaseId,
    provider: vine.enum(paymentProviders),
    providerPriceId: providerId,
    interval: vine.enum(['month', 'year']),
    currency: vine.string().fixedLength(3),
    unitAmount: vine.number().min(0),
    taxBehavior: vine.enum(['inclusive', 'exclusive']).optional(),
    isActive: vine.boolean().optional(),
    trialDays,
  })
)

/**
 * Validator for listing plugin purchasable prices (admin)
 */
export const listPurchasablePricesValidator = vine.compile(
  vine.object({
    pluginId: vine.string().minLength(1).maxLength(100).optional(),
  })
)

/**
 * Validator for creating a plugin purchasable price (admin)
 */
export const createPurchasablePriceValidator = vine.compile(
  vine.object({
    pluginId: vine.string().minLength(1).maxLength(100),
    sku: vine.string().minLength(1).maxLength(64),
    provider: vine.enum(paymentProviders),
    providerPriceId: vine.string().trim().minLength(1).maxLength(255),
    currency: vine.string().fixedLength(3),
    unitAmount: vine.number().withoutDecimals().min(0),
    isActive: vine.boolean().optional(),
  })
)

/**
 * Validator for updating a plugin purchasable price (admin)
 */
export const updatePurchasablePriceValidator = vine.compile(
  vine.object({
    providerPriceId: vine.string().trim().minLength(1).maxLength(255).optional(),
    unitAmount: vine.number().withoutDecimals().min(0).optional(),
    isActive: vine.boolean().optional(),
  })
)

/**
 * Validator for updating a price (admin)
 */
export const updatePriceValidator = vine.compile(
  vine.object({
    providerPriceId: providerId.optional(),
    unitAmount: vine.number().min(0).optional(),
    taxBehavior: vine.enum(['inclusive', 'exclusive']).optional(),
    isActive: vine.boolean().optional(),
    trialDays,
  })
)
