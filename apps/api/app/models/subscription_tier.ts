import { DateTime } from 'luxon'
import { column, hasMany } from '@adonisjs/lucid/orm'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import BaseModel from '#models/base_model'
import type { HasMany } from '@adonisjs/lucid/types/relations'
import Subscription from '#models/subscription'

export const FREE_TIER_SLUG = 'free'

export default class SubscriptionTier extends BaseModel {
  static table = 'subscription_tiers'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare slug: string

  @column()
  declare name: string

  @column()
  declare level: number

  @column()
  declare maxTeamMembers: number | null

  @column()
  declare priceMonthly: number | null

  @column()
  declare yearlyDiscountPercent: number | null

  @column()
  declare features: Record<string, unknown> | null

  @column()
  declare isActive: boolean

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null

  @hasMany(() => Subscription, { foreignKey: 'tierId' })
  declare subscriptions: HasMany<typeof Subscription>

  /**
   * Find tier by slug
   *
   * @param slug - The tier slug to find
   * @param trx - Optional transaction client with RLS context set
   */
  static async findBySlug(
    slug: string,
    trx?: TransactionClientContract
  ): Promise<SubscriptionTier | null> {
    const queryOptions = trx ? { client: trx } : {}
    return this.query(queryOptions).where('slug', slug).first()
  }

  /**
   * Find tier by slug or fail
   *
   * @param slug - The tier slug to find
   * @param trx - Optional transaction client with RLS context set
   */
  static async findBySlugOrFail(
    slug: string,
    trx?: TransactionClientContract
  ): Promise<SubscriptionTier> {
    const queryOptions = trx ? { client: trx } : {}
    return this.query(queryOptions).where('slug', slug).firstOrFail()
  }

  /**
   * Find a tier and lock it until the end of the transaction, so that what is decided from it
   * still holds when it is written
   */
  static async findForUpdateOrFail(
    id: number,
    trx: TransactionClientContract
  ): Promise<SubscriptionTier> {
    return this.query({ client: trx }).where('id', id).forUpdate().firstOrFail()
  }

  /**
   * Get the free tier, or null when an administrator deactivated or deleted it
   *
   * @param trx - Optional transaction client with RLS context set
   */
  static async getFreeTierOrNull(
    trx?: TransactionClientContract
  ): Promise<SubscriptionTier | null> {
    const tier = await this.findBySlug(FREE_TIER_SLUG, trx)
    return tier?.isActive ? tier : null
  }

  /**
   * Get the tier of a tenant without a subscription: the free tier, or "No plan" when there is
   * no active one. It never falls back to another tier, which would give paid features away.
   *
   * @param trx - Optional transaction client with RLS context set
   */
  static async getDefaultTier(trx?: TransactionClientContract): Promise<SubscriptionTier> {
    return (await this.getFreeTierOrNull(trx)) ?? this.noPlan()
  }

  /**
   * The lowest access there is: every limit has the lowest value that can be configured, because
   * a limit that is left out falls back to the general default. It has no row, so no subscription
   * can reference it. It keeps the
   * slug of the free tier, by which the rest of the code recognizes a tenant that does not pay.
   */
  private static noPlan(): SubscriptionTier {
    return new SubscriptionTier().fill({
      id: 0,
      slug: FREE_TIER_SLUG,
      name: 'No plan',
      level: 0,
      maxTeamMembers: 1,
      priceMonthly: null,
      yearlyDiscountPercent: null,
      features: {
        quotas: { maxPendingInvitations: 1, maxAuthTokensPerTenant: 1, maxAuthTokensPerUser: 1 },
      },
      isActive: false,
    })
  }

  /**
   * Check if this is the free tier, active or not
   */
  isFreeTier(): boolean {
    return this.slug === FREE_TIER_SLUG
  }

  /**
   * Get all active tiers ordered by level
   *
   * @param trx - Optional transaction client with RLS context set
   */
  static async getActiveTiers(trx?: TransactionClientContract): Promise<SubscriptionTier[]> {
    const queryOptions = trx ? { client: trx } : {}
    return this.query(queryOptions).where('isActive', true).orderBy('level', 'asc')
  }

  /**
   * Check if this tier has access to another tier
   * (i.e., this tier's level is >= the other tier's level)
   */
  hasAccessToTier(other: SubscriptionTier): boolean {
    return this.level >= other.level
  }
}
