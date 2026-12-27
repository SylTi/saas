import type { HttpContext } from '@adonisjs/core/http'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { AdminSubscriptionTierDTO } from '@saas/shared'
import Product from '#models/product'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import { serializeTier } from '#services/subscription_tier_serializer'
import {
  describeTierPlugins,
  includablePlugins,
  replaceTierPlugins,
} from '#services/subscription_tier_plugins'
import { systemOps } from '#services/system_operation_service'
import { isForeignKeyViolation } from '#utils/database_errors'
import { createTierValidator, updateTierValidator } from '#validators/admin'

/**
 * Describe the rows that reference a tier: "2 subscriptions (past ones included) and 1 product".
 * Past subscriptions count: they are the billing history of their tenant.
 */
async function describeTierUsage(
  tierId: number,
  trx: TransactionClientContract
): Promise<string | null> {
  const subscriptions = await Subscription.query({ client: trx })
    .where('tierId', tierId)
    .count('* as total')
  const products = await Product.query({ client: trx }).where('tierId', tierId).count('* as total')

  const usage = [
    {
      name: 'subscription',
      total: Number(subscriptions[0].$extras.total),
      note: ' (past ones included)',
    },
    { name: 'product', total: Number(products[0].$extras.total), note: '' },
  ]
    .filter(({ total }) => total > 0)
    .map(({ name, total, note }) => `${total} ${name}${total === 1 ? '' : 's'}${note}`)
  return usage.join(' and ') || null
}

/** Why a tier is kept, and what to do instead */
function tierInUse(usage: string, isActive: boolean): string {
  const advice = isActive
    ? 'Deactivate it instead, so that nobody can choose it.'
    : 'It is already inactive, so nobody can choose it.'
  return `This tier cannot be deleted, because it is used by ${usage}. ${advice}`
}

/**
 * Delete a tier unless something needs it.
 *
 * @returns Why the tier is kept, or null when it was deleted
 */
async function deleteUnusedTier(id: number): Promise<string | null> {
  try {
    return await systemOps.withSystemContext(async (trx) => {
      const tier = await SubscriptionTier.findForUpdateOrFail(id, trx)
      const usage = await describeTierUsage(tier.id, trx)
      if (usage) return tierInUse(usage, tier.isActive)
      // No row references it for these tenants, so the counts above do not show them
      if (tier.isFreeTier() && tier.isActive) {
        return 'Deactivate the free tier before you delete it: tenants without a subscription use it.'
      }
      await tier.delete()
      return null
    })
  } catch (error) {
    // Referenced by a row that was added after the check
    if (isForeignKeyViolation(error)) {
      return 'This tier cannot be deleted, because it was used in the meantime. Deactivate it instead.'
    }
    throw error
  }
}

const PRICED_AT_LEVEL_0 = {
  error: 'ValidationError',
  message:
    'A tier with a price needs a level of 1 or more. Level 0 is for tenants that do not pay.',
}

/** Level 0 means "does not pay" to the API, the web app and the plugins */
function isPricedAtLevel0(level: number, priceMonthly: number | null): boolean {
  // PostgreSQL returns numeric columns as strings
  return level === 0 && Number(priceMonthly) > 0
}

/** A tier with the plugins it includes, its own and the inherited ones */
async function serializeWithPlugins(tier: SubscriptionTier): Promise<AdminSubscriptionTierDTO> {
  const tiers = await SubscriptionTier.query().orderBy('level', 'asc')
  const tierPlugins = await describeTierPlugins(tiers)
  return { ...serializeTier(tier), ...tierPlugins.get(tier.id)! }
}

export default class AdminTiersController {
  /**
   * List all available subscription tiers, with the plugins they include
   */
  async index({ response }: HttpContext): Promise<void> {
    const tiers = await SubscriptionTier.query().orderBy('level', 'asc')
    const tierPlugins = await describeTierPlugins(tiers)

    response.json({
      data: tiers.map((tier) => ({
        ...serializeTier(tier),
        ...tierPlugins.get(tier.id)!,
        createdAt: tier.createdAt.toISO(),
        updatedAt: tier.updatedAt?.toISO() ?? null,
      })),
    })
  }

  /**
   * List the plugins that a tier can include
   */
  async plugins({ response }: HttpContext): Promise<void> {
    response.json({ data: includablePlugins() })
  }

  /**
   * Create a new subscription tier
   */
  async store({ request, response }: HttpContext): Promise<void> {
    const data = await request.validateUsing(createTierValidator)
    const level = data.level ?? 0
    const priceMonthly = data.priceMonthly ?? null
    if (isPricedAtLevel0(level, priceMonthly)) {
      return response.badRequest(PRICED_AT_LEVEL_0)
    }

    const slug = data.slug.toLowerCase()
    const existing = await SubscriptionTier.findBySlug(slug)
    if (existing) {
      return response.conflict({
        error: 'ConflictError',
        message: 'A tier with this slug already exists',
      })
    }

    const tier = await systemOps.withSystemContext(async (trx) => {
      const created = await SubscriptionTier.create(
        {
          slug,
          name: data.name,
          level,
          maxTeamMembers: data.maxTeamMembers ?? null,
          priceMonthly,
          yearlyDiscountPercent: data.yearlyDiscountPercent ?? null,
          features: data.features ?? null,
          isActive: data.isActive ?? true,
        },
        { client: trx }
      )
      if (data.plugins) {
        await replaceTierPlugins(created.id, data.plugins, trx)
      }
      return created
    })

    response.created({
      data: await serializeWithPlugins(tier),
      message: 'Tier created successfully',
    })
  }

  /**
   * Update a subscription tier
   */
  async update({ params, request, response }: HttpContext): Promise<void> {
    const { plugins, ...data } = await request.validateUsing(updateTierValidator)

    const tier = await systemOps.withSystemContext(async (trx) => {
      const lockedTier = await SubscriptionTier.findForUpdateOrFail(params.id, trx)
      const { level, priceMonthly } = lockedTier
      lockedTier.merge(data)
      // A tier that is already priced at level 0 can still be renamed or withdrawn
      const isRepriced =
        lockedTier.level !== level || Number(lockedTier.priceMonthly) !== Number(priceMonthly)
      if (isRepriced && isPricedAtLevel0(lockedTier.level, lockedTier.priceMonthly)) return null
      if (plugins) {
        await replaceTierPlugins(lockedTier.id, plugins, trx)
      }
      return lockedTier.save()
    })
    if (!tier) {
      return response.badRequest(PRICED_AT_LEVEL_0)
    }

    response.json({
      data: await serializeWithPlugins(tier),
      message: 'Tier updated successfully',
    })
  }

  /**
   * Delete a subscription tier
   */
  async destroy({ params, response }: HttpContext): Promise<void> {
    const conflict = await deleteUnusedTier(params.id)
    if (conflict) {
      return response.conflict({ error: 'ConflictError', message: conflict })
    }

    response.json({
      message: 'Tier deleted successfully',
    })
  }
}
