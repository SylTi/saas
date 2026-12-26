import { DateTime } from 'luxon'
import { column, belongsTo, scope } from '@adonisjs/lucid/orm'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import BaseModel from '#models/base_model'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import SubscriptionTier from '#models/subscription_tier'
import Tenant from '#models/tenant'

export type SubscriptionStatus = 'active' | 'expired' | 'cancelled'

export default class Subscription extends BaseModel {
  @column({ isPrimary: true })
  declare id: number

  @column()
  declare tenantId: number

  @column()
  declare tierId: number

  @column()
  declare status: SubscriptionStatus

  @column.dateTime()
  declare startsAt: DateTime

  @column.dateTime()
  declare expiresAt: DateTime | null

  /** The provider ends this subscription at expiresAt instead of renewing it */
  @column()
  declare cancelAtPeriodEnd: boolean

  /**
   * While the subscription is active: the provider pauses it at the end of the period. Once it
   * is not: the provider can still bill it, because it is paused there, or because another
   * subscription replaced it here and the provider did not confirm its cancellation yet.
   */
  @column()
  declare pauseAtPeriodEnd: boolean

  /** End of the free trial the subscription started with; null when it started without one */
  @column.dateTime()
  declare trialEndsAt: DateTime | null

  @column()
  declare providerName: string | null

  @column()
  declare providerSubscriptionId: string | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null

  @belongsTo(() => SubscriptionTier, { foreignKey: 'tierId' })
  declare tier: BelongsTo<typeof SubscriptionTier>

  @belongsTo(() => Tenant, { foreignKey: 'tenantId' })
  declare tenant: BelongsTo<typeof Tenant>

  /**
   * Scope: only active subscriptions
   */
  static active = scope((query) => {
    query.where('status', 'active')
  })

  /**
   * Scope: subscriptions for a specific tenant
   */
  static forTenant = scope((query, tenantId: number) => {
    query.where('tenantId', tenantId)
  })

  /**
   * Check if subscription is currently active
   */
  isActive(): boolean {
    return this.status === 'active'
  }

  /**
   * Whether a payment provider bills this subscription
   */
  isProviderManaged(): boolean {
    return Boolean(this.providerSubscriptionId)
  }

  /**
   * Whether the subscription is billed again at the end of the period. Only a payment provider
   * renews: one granted for a limited time just ends.
   */
  willRenew(): boolean {
    return (
      this.isActive() &&
      this.isProviderManaged() &&
      !this.cancelAtPeriodEnd &&
      !this.pauseAtPeriodEnd
    )
  }

  /**
   * Whether access stops at the end of the period, although the provider can bill again later.
   * Such a subscription can still be cancelled.
   */
  willPause(): boolean {
    return this.isActive() && this.isProviderManaged() && this.pauseAtPeriodEnd
  }

  /**
   * End this subscription here because another one replaces it. The provider goes on billing it
   * until it reports a cancellation, so getBilledByProvider() must still find it.
   */
  markReplaced(): void {
    this.status = 'cancelled'
    this.pauseAtPeriodEnd = this.isProviderManaged() && !this.cancelAtPeriodEnd
  }

  /**
   * Whether the subscription no longer gives access because its end date passed.
   *
   * The provider decides when a subscription it bills is over, and reports that with a final
   * event. Until then expires_at is only the end of the last period we know was paid: it passes
   * at every renewal, before the webhook of the renewal arrives.
   */
  isExpired(): boolean {
    if (!this.expiresAt || this.isProviderManaged()) return false
    return this.expiresAt <= DateTime.now()
  }

  /**
   * Check if subscription should be marked as expired
   */
  shouldExpire(): boolean {
    return this.status === 'active' && this.isExpired()
  }

  /**
   * Get active subscription for a tenant
   *
   * @param tenantId - The tenant to get subscription for
   * @param trx - Optional transaction client with RLS context set
   */
  static async getActiveForTenant(
    tenantId: number,
    trx?: TransactionClientContract
  ): Promise<Subscription | null> {
    const queryOptions = trx ? { client: trx } : {}
    return this.query(queryOptions)
      .withScopes((scopes) => scopes.forTenant(tenantId))
      .withScopes((scopes) => scopes.active())
      .preload('tier')
      .orderBy('createdAt', 'desc')
      .first()
  }

  /**
   * Get the subscriptions a payment provider bills for a tenant, or can bill again: the active
   * ones, the paused ones and the replaced ones whose cancellation it did not confirm
   *
   * @param trx - Transaction client with RLS context set
   */
  static async getBilledByProvider(
    tenantId: number,
    trx: TransactionClientContract
  ): Promise<Subscription[]> {
    return this.query({ client: trx })
      .where('tenantId', tenantId)
      .whereNotNull('providerSubscriptionId')
      .where((query) => {
        query.where('status', 'active').orWhere('pauseAtPeriodEnd', true)
      })
  }

  /**
   * Whether the tenant has had a free trial, past subscriptions included. A tenant gets only one.
   *
   * @param trx - Optional transaction client with RLS context set
   */
  static async hasHadTrial(tenantId: number, trx?: TransactionClientContract): Promise<boolean> {
    const row = await this.query(trx ? { client: trx } : {})
      .where('tenantId', tenantId)
      .whereNotNull('trialEndsAt')
      .select('id')
      .first()
    return row !== null
  }

  /**
   * Get the subscriptions that give access now, by tenant ID. Tenants without one are left out.
   */
  static async getCurrentByTenant(tenantIds: number[]): Promise<Map<number, Subscription>> {
    if (tenantIds.length === 0) return new Map()

    const subscriptions = await this.query()
      .whereIn('tenantId', tenantIds)
      .withScopes((scopes) => scopes.active())
      .preload('tier')
    return new Map(
      subscriptions.filter((row) => !row.isExpired()).map((row) => [row.tenantId, row])
    )
  }

  /**
   * Create a new subscription for a tenant
   *
   * @param tenantId - The tenant ID
   * @param tierId - The subscription tier ID
   * @param expiresAt - Optional expiration date
   * @param trx - Optional transaction client with RLS context set
   */
  static async createForTenant(
    tenantId: number,
    tierId: number,
    expiresAt: DateTime | null = null,
    trx?: TransactionClientContract
  ): Promise<Subscription> {
    const createOptions = trx ? { client: trx } : {}
    const subscription = await this.create(
      {
        tenantId,
        tierId,
        status: 'active',
        startsAt: DateTime.now(),
        expiresAt,
      },
      createOptions
    )
    if (trx) {
      subscription.useTransaction(trx)
    }
    await subscription.load('tier')
    return subscription
  }

  /**
   * Cancel all active subscriptions for a tenant and create a new free one. Without an active
   * free tier the tenant is left without a subscription, see SubscriptionTier.getDefaultTier().
   *
   * @param tenantId - The tenant to downgrade
   * @param trx - Optional transaction client with RLS context already set
   *
   * When called from webhook handlers, pass the transaction that already has
   * RLS context set via setRlsContext(). This ensures all operations use the
   * same RLS context and transaction.
   */
  static async downgradeTenantToFree(
    tenantId: number,
    trx?: TransactionClientContract
  ): Promise<Subscription | null> {
    // Find and cancel active subscriptions
    const queryOptions = trx ? { client: trx } : {}
    const activeSubscriptions = await this.query(queryOptions)
      .withScopes((scopes) => scopes.forTenant(tenantId))
      .withScopes((scopes) => scopes.active())

    for (const sub of activeSubscriptions) {
      sub.status = 'cancelled'
      if (trx) sub.useTransaction(trx)
      await sub.save()
    }

    const freeTier = await SubscriptionTier.getFreeTierOrNull(trx)
    if (!freeTier) return null

    // Create new free subscription
    const subscription = new Subscription()
    subscription.tenantId = tenantId
    subscription.tierId = freeTier.id
    subscription.status = 'active'
    subscription.startsAt = DateTime.now()
    if (trx) subscription.useTransaction(trx)
    await subscription.save()
    await subscription.load('tier')
    return subscription
  }

  /**
   * Create subscription with provider info
   *
   * @param tenantId - The tenant ID
   * @param tierId - The subscription tier ID
   * @param providerName - The payment provider name
   * @param providerSubscriptionId - The provider's subscription ID
   * @param expiresAt - Optional expiration date
   * @param trx - Optional transaction client with RLS context set
   */
  static async createWithProvider(
    tenantId: number,
    tierId: number,
    providerName: string,
    providerSubscriptionId: string,
    expiresAt: DateTime | null = null,
    trx?: TransactionClientContract
  ): Promise<Subscription> {
    const createOptions = trx ? { client: trx } : {}
    const subscription = await this.create(
      {
        tenantId,
        tierId,
        status: 'active',
        startsAt: DateTime.now(),
        expiresAt,
        providerName,
        providerSubscriptionId,
      },
      createOptions
    )
    if (trx) {
      subscription.useTransaction(trx)
    }
    await subscription.load('tier')
    return subscription
  }
}
