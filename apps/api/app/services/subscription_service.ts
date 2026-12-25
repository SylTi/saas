import { DateTime } from 'luxon'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import Subscription from '#models/subscription'
import SubscriptionTier, { FREE_TIER_SLUG } from '#models/subscription_tier'
import MailService from '#services/mail_service'
import { retryOnActiveSubscriptionConflict } from '#utils/active_subscription_conflict'
import { setSystemRlsContext, setRlsContext } from '#utils/rls_context'
import { runInRlsTransaction } from '#utils/rls_transaction'

/** Failed payments are retried for days before a provider ends the subscription */
const OVERDUE_AFTER_DAYS = 3

/** A tenant cannot be moved to the requested tier; the message says why */
export class TierNotAssignableError extends Error {}

/**
 * The tier to assign, or null when the tenant is left without one: "free" means "no paid plan",
 * which gives the free tier only while that is active.
 */
async function findAssignableTier(
  slug: string,
  trx: TransactionClientContract
): Promise<SubscriptionTier | null> {
  if (slug === FREE_TIER_SLUG) return SubscriptionTier.getFreeTierOrNull(trx)

  const tier = await SubscriptionTier.findBySlug(slug, trx)
  if (!tier) throw new TierNotAssignableError('Invalid subscription tier')
  if (!tier.isActive) {
    throw new TierNotAssignableError(
      'This subscription tier is inactive. Activate it before you assign it.'
    )
  }
  return tier
}

interface ExpiredSubscription {
  tenantId: number
  tenantName: string
  ownerEmail: string
  ownerName?: string | null
  previousTierName: string
  expiresAt: string
}

export default class SubscriptionService {
  /**
   * Find and expire all subscriptions that have passed their expiration date
   * All subscriptions are tenant-based (tenant is the billing unit)
   *
   * Subscriptions billed by a payment provider are left to its webhooks, see
   * Subscription.isExpired(). An old end date there means that webhooks were lost.
   *
   * Uses system RLS context (user_id=0) since this runs from scheduled command
   * outside of any HttpContext.
   */
  async processExpiredSubscriptions(): Promise<ExpiredSubscription[]> {
    const now = DateTime.now()
    const expiredTenants: ExpiredSubscription[] = []

    // Wrap in transaction with system RLS context
    await db.transaction(async (trx) => {
      // Set system RLS context for cross-tenant operations
      await setSystemRlsContext(trx)

      const freeTier = await SubscriptionTier.getFreeTierOrNull(trx)

      // Lock eligible rows so overlapping jobs cannot expire the same subscription twice
      const subscriptionsToExpire = await Subscription.query({ client: trx })
        .where('status', 'active')
        .whereHas('tier', (query) => query.whereNot('slug', FREE_TIER_SLUG))
        .whereNotNull('expiresAt')
        .where('expiresAt', '<=', now.toSQL())
        .orderBy('id', 'asc')
        .forUpdate()
        .preload('tier')
        .preload('tenant', (query) => {
          query.preload('owner')
        })

      this.reportOverdueProviderSubscriptions(subscriptionsToExpire)

      for (const subscription of subscriptionsToExpire) {
        if (!subscription.isExpired()) continue

        const tenant = subscription.tenant
        if (!tenant) continue

        const ownerEmail = tenant.owner?.email

        if (ownerEmail) {
          expiredTenants.push({
            tenantId: tenant.id,
            tenantName: tenant.name,
            ownerEmail,
            ownerName: tenant.owner?.fullName,
            previousTierName: subscription.tier.name,
            expiresAt: subscription.expiresAt?.toISO() ?? '',
          })
        }

        // Switch to tenant-scoped RLS context for the update
        await setRlsContext(trx, tenant.id)

        // Expire the current subscription
        subscription.status = 'expired'
        subscription.useTransaction(trx)
        await subscription.save()

        // Create new free subscription
        if (!freeTier) continue
        const newSubscription = new Subscription()
        newSubscription.tenantId = tenant.id
        newSubscription.tierId = freeTier.id
        newSubscription.status = 'active'
        newSubscription.startsAt = DateTime.now()
        newSubscription.useTransaction(trx)
        await newSubscription.save()
      }
    })

    return expiredTenants
  }

  private reportOverdueProviderSubscriptions(subscriptions: Subscription[]): void {
    const limit = DateTime.now().minus({ days: OVERDUE_AFTER_DAYS })
    const overdue = subscriptions.filter(
      (row) => row.isProviderManaged() && row.expiresAt && row.expiresAt <= limit
    )
    if (overdue.length === 0) return
    logger.warn(
      { subscriptionIds: overdue.map(({ id }) => id) },
      'Subscriptions passed the end of their paid period without news from the payment provider'
    )
  }

  /**
   * Update tenant subscription tier. Without an active free tier, "free" only ends the current
   * subscription, and the result is null.
   *
   * A subscription that a payment provider bills is not cancelled there.
   *
   * Uses system RLS context because:
   * - This is called from admin operations that don't have tenant context
   * - Admin operations need to modify subscriptions across any tenant
   *
   * @throws {TierNotAssignableError} When the tier does not exist or is inactive
   */
  async updateTenantSubscription(
    tenantId: number,
    tierSlug: string,
    expiresAt: DateTime | null = null
  ): Promise<Subscription | null> {
    const replaceSubscription = async (
      trx: TransactionClientContract
    ): Promise<Subscription | null> => {
      const tier = await findAssignableTier(tierSlug, trx)

      // Cancel current active subscription
      const activeSubscriptions = await Subscription.query({ client: trx })
        .where('tenantId', tenantId)
        .where('status', 'active')

      for (const sub of activeSubscriptions) {
        sub.markReplaced()
        sub.useTransaction(trx)
        await sub.save()
      }

      // Create new subscription
      if (!tier) return null
      return Subscription.createForTenant(tenantId, tier.id, expiresAt, trx)
    }

    return retryOnActiveSubscriptionConflict(() =>
      runInRlsTransaction(setSystemRlsContext, replaceSubscription)
    )
  }

  async sendExpirationEmail(subscription: ExpiredSubscription): Promise<boolean> {
    const result = await new MailService().sendSubscriptionExpirationEmail(
      subscription.ownerEmail,
      subscription.ownerName || 'there',
      { id: subscription.tenantId, name: subscription.tenantName },
      subscription.previousTierName
    )
    if (!result.success) {
      throw new Error(result.error ?? 'Subscription expiration email delivery failed')
    }
    return result.id !== 'dev-mode'
  }
}
