import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import MailService from '#services/mail_service'
import { setSystemRlsContext, setRlsContext } from '#utils/rls_context'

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

      // Get free tier for comparison
      const freeTier = await SubscriptionTier.query({ client: trx })
        .where('slug', 'free')
        .firstOrFail()

      // Lock eligible rows so overlapping jobs cannot expire the same subscription twice
      const subscriptionsToExpire = await Subscription.query({ client: trx })
        .where('status', 'active')
        .whereNot('tierId', freeTier.id)
        .whereNotNull('expiresAt')
        .where('expiresAt', '<=', now.toSQL())
        .orderBy('id', 'asc')
        .forUpdate()
        .preload('tier')
        .preload('tenant', (query) => {
          query.preload('owner')
        })

      for (const subscription of subscriptionsToExpire) {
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

  /**
   * Update tenant subscription tier
   *
   * Uses system RLS context because:
   * - This is called from admin operations that don't have tenant context
   * - Admin operations need to modify subscriptions across any tenant
   */
  async updateTenantSubscription(
    tenantId: number,
    tierSlug: string,
    expiresAt: DateTime | null = null
  ): Promise<Subscription> {
    return db.transaction(async (trx) => {
      // Set system RLS context for cross-tenant admin operations
      await setSystemRlsContext(trx)

      const tier = await SubscriptionTier.findBySlugOrFail(tierSlug, trx)

      // Cancel current active subscription
      const activeSubscriptions = await Subscription.query({ client: trx })
        .where('tenantId', tenantId)
        .where('status', 'active')

      for (const sub of activeSubscriptions) {
        sub.status = 'cancelled'
        sub.useTransaction(trx)
        await sub.save()
      }

      // Create new subscription
      return Subscription.createForTenant(tenantId, tier.id, expiresAt, trx)
    })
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
