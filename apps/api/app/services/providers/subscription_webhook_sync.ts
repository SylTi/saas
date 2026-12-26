import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { DateTime } from 'luxon'
import type { PaymentProviderName } from '@saas/shared'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { WebhookResult } from '#services/types/payment_provider'
import PaymentCustomer from '#models/payment_customer'
import ProcessedWebhookEvent, { type WebhookEventClaim } from '#models/processed_webhook_event'
import Subscription, { type SubscriptionStatus } from '#models/subscription'
import {
  recordDiscountRedemption,
  type DiscountRedemption,
} from '#services/providers/checkout_discount'
import {
  announcePaymentFailed,
  announceSubscriptionCancelled,
  type PaymentFailure,
} from '#services/providers/subscription_announcements'
import { retryOnActiveSubscriptionConflict } from '#utils/active_subscription_conflict'
import { setRlsContext, setSystemRlsContext } from '#utils/rls_context'

/**
 * Subscription rules shared by the payment providers. Providers verify and read their own
 * payloads; everything that decides what a tenant is entitled to lives here.
 */

/** The event with which each provider reports that a subscription is over */
const FINAL_EVENT_TYPES: Record<PaymentProviderName, string> = {
  stripe: 'customer.subscription.deleted',
  paddle: 'subscription.canceled',
  lemonsqueezy: 'subscription_expired',
  polar: 'subscription.revoked',
}

/**
 * Access per provider status. past_due keeps access while the provider retries the payment;
 * unpaid means the retries are over.
 */
const SUBSCRIPTION_STATUSES: Record<PaymentProviderName, Record<string, SubscriptionStatus>> = {
  stripe: {
    active: 'active',
    trialing: 'active',
    past_due: 'active',
    canceled: 'cancelled',
    unpaid: 'expired',
    incomplete: 'expired',
    incomplete_expired: 'expired',
    paused: 'expired',
  },
  paddle: {
    active: 'active',
    trialing: 'active',
    past_due: 'active',
    paused: 'cancelled',
    canceled: 'cancelled',
  },
  lemonsqueezy: {
    on_trial: 'active',
    active: 'active',
    past_due: 'active',
    // Valid until ends_at, when LemonSqueezy reports it as expired
    cancelled: 'active',
    paused: 'cancelled',
    pause: 'cancelled',
    unpaid: 'expired',
    expired: 'expired',
  },
  polar: {
    active: 'active',
    trialing: 'active',
    past_due: 'active',
    canceled: 'cancelled',
    unpaid: 'expired',
    incomplete: 'expired',
    incomplete_expired: 'expired',
  },
}

/** Logged when an operator has to act */
const STILL_BILLED = 'A replaced subscription is still billed: cancel it at the payment provider'

export interface NewProviderSubscription {
  provider: PaymentProviderName
  tenantId: number
  tierId: number
  customerId: string
  providerSubscriptionId: string
  status: SubscriptionStatus
  expiresAt: DateTime | null
  /** The subscription ends at expiresAt instead of renewing */
  cancelAtPeriodEnd: boolean
  /** Discount code used in the checkout, from its metadata */
  discount: DiscountRedemption | null
  /**
   * End of the free trial the subscription starts with. Reported by the providers whose checkout
   * can start one (CHECKOUT_TRIAL_PROVIDERS), so that a tenant gets only one.
   */
  trialEndsAt?: DateTime | null
  /** Stop the renewal of a subscription at this provider */
  cancelAtProvider: (providerSubscriptionId: string) => Promise<void>
}

export interface ProviderSubscriptionState {
  status: SubscriptionStatus
  /** null when the event does not say; the known date is then kept */
  expiresAt: DateTime | null
  /** The subscription ends at expiresAt instead of renewing */
  cancelAtPeriodEnd: boolean
  /** The subscription pauses at expiresAt (only Paddle can schedule that), or is paused now */
  pauseAtPeriodEnd?: boolean
  /** undefined when the event does not name a price we know */
  tierId?: number
}

/**
 * Parse a provider timestamp; missing or malformed values become null
 */
export function parseProviderDate(value: unknown): DateTime | null {
  const date = typeof value === 'string' ? DateTime.fromISO(value) : null
  return date?.isValid ? date : null
}

/**
 * Translate a provider status. A status we do not know never grants paid access.
 */
export function mapProviderStatus(
  provider: PaymentProviderName,
  providerStatus: string
): SubscriptionStatus {
  const status = SUBSCRIPTION_STATUSES[provider][providerStatus]
  if (!status) {
    logger.warn({ provider, providerStatus }, 'Unknown provider subscription status')
    return 'expired'
  }
  return status
}

/**
 * Apply an event exactly once: the claim and the changes made by the handler are committed
 * together. Handlers must announce changes through subscription_announcements.ts, never directly.
 */
export async function processWebhookEvent(
  event: WebhookEventClaim,
  handler: (trx: TransactionClientContract) => Promise<void>
): Promise<WebhookResult> {
  const applyOnce = async (trx: TransactionClientContract): Promise<boolean> => {
    if (event.subjectId) {
      // Events of one subscription are applied one at a time, even before its row exists
      await trx.rawQuery('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [
        `${event.provider}:${event.subjectId}`,
      ])
    }
    if (!(await ProcessedWebhookEvent.claim(event, trx))) return false
    await handler(trx)
    return true
  }
  const claimed = await retryOnActiveSubscriptionConflict(() => db.transaction(applyOnce))

  return claimed
    ? { processed: true, eventType: event.eventType }
    : { processed: false, eventType: event.eventType, message: 'Event already processed' }
}

/**
 * Find and lock the local row of a provider subscription, and switch the transaction to the
 * RLS context of its tenant. Returns null for subscriptions created outside our system.
 */
export async function findProviderSubscription(
  provider: PaymentProviderName,
  providerSubscriptionId: string,
  trx: TransactionClientContract
): Promise<Subscription | null> {
  // The tenant is unknown until the row is read
  await setSystemRlsContext(trx)
  const subscription = await Subscription.query({ client: trx })
    .where('providerName', provider)
    .where('providerSubscriptionId', providerSubscriptionId)
    .forUpdate()
    .first()
  if (subscription) {
    await setRlsContext(trx, subscription.tenantId)
  }
  return subscription
}

/**
 * Record a subscription bought through a checkout. Returns the row when it became the tenant's
 * active subscription, null when there is nothing to announce (already recorded or not active).
 */
export async function provisionSubscription(
  input: NewProviderSubscription,
  trx: TransactionClientContract
): Promise<Subscription | null> {
  const { provider, tenantId, providerSubscriptionId } = input
  if (await findProviderSubscription(provider, providerSubscriptionId, trx)) {
    return null
  }

  await setRlsContext(trx, tenantId)
  await PaymentCustomer.upsertByTenant(tenantId, provider, input.customerId, trx)

  // The end of the subscription may have been delivered before its checkout
  const hasEnded = await ProcessedWebhookEvent.hasProcessedType(
    provider,
    providerSubscriptionId,
    FINAL_EVENT_TYPES[provider],
    trx
  )
  const status = hasEnded ? 'cancelled' : input.status
  if (status === 'active') {
    const billedRows = await Subscription.getBilledByProvider(tenantId, trx)
    await cancelRows(await findActiveRows(tenantId, trx))
    stopBillingAfterCommit(billedRows, input, trx)
  }

  const subscription = await Subscription.create(
    {
      tenantId,
      tierId: input.tierId,
      status,
      startsAt: DateTime.now(),
      expiresAt: input.expiresAt,
      cancelAtPeriodEnd: input.cancelAtPeriodEnd,
      trialEndsAt: input.trialEndsAt ?? null,
      providerName: provider,
      providerSubscriptionId,
    },
    { client: trx }
  )
  if (input.discount && input.status === 'active') {
    await recordDiscountRedemption(input.discount, tenantId, trx)
  }
  return status === 'active' ? subscription : null
}

/**
 * Two checkouts opened side by side can both be paid, and a tenant can buy another plan while a
 * subscription is paused. Only the last one stays active here, so the provider must stop billing
 * the others. A failure is logged and does not undo the new subscription.
 */
function stopBillingAfterCommit(
  billedRows: Subscription[],
  { provider, tenantId, cancelAtProvider }: NewProviderSubscription,
  trx: TransactionClientContract
): void {
  if (billedRows.length === 0) return

  trx.after('commit', async () => {
    for (const { providerName, providerSubscriptionId } of billedRows) {
      const details = { tenantId, providerName, providerSubscriptionId }
      try {
        if (providerName !== provider) {
          throw new Error(`Subscription is billed by ${providerName}, not by ${provider}`)
        }
        await cancelAtProvider(providerSubscriptionId!)
        logger.info(details, 'Cancelled a replaced subscription at the payment provider')
      } catch (error) {
        logger.error({ ...details, err: error }, STILL_BILLED)
      }
    }
  })
}

/**
 * Bring a row in line with the state reported by the provider. Returns the status it had
 * before, or null when the event must not change anything.
 */
export async function applySubscriptionState(
  subscription: Subscription,
  state: ProviderSubscriptionState,
  event: WebhookEventClaim,
  trx: TransactionClientContract
): Promise<SubscriptionStatus | null> {
  if (await isOutdated(event, trx)) return null

  const previousStatus = subscription.status
  if (state.status === 'active' && previousStatus !== 'active') {
    const activeRows = await findActiveRows(subscription.tenantId, trx)
    // Another paid subscription replaced this one: it must not come back
    if (activeRows.some((row) => !row.tier.isFreeTier())) {
      await refuseRevival(subscription, state)
      return null
    }
    await cancelRows(activeRows)
  }

  subscription.status = state.status
  subscription.expiresAt = state.expiresAt ?? subscription.expiresAt
  subscription.cancelAtPeriodEnd = state.cancelAtPeriodEnd
  subscription.pauseAtPeriodEnd = state.pauseAtPeriodEnd ?? false
  subscription.tierId = state.tierId ?? subscription.tierId
  await subscription.save()

  if (state.status !== 'active') {
    await ensureActiveSubscription(subscription.tenantId, trx)
  }
  return previousStatus
}

/**
 * A replaced subscription is active at the provider. That is expected until the end of its paid
 * period once it is cancelled there; otherwise the tenant pays for two subscriptions.
 */
async function refuseRevival(
  subscription: Subscription,
  state: ProviderSubscriptionState
): Promise<void> {
  if (!state.cancelAtPeriodEnd) {
    const { tenantId, providerName, providerSubscriptionId } = subscription
    logger.error({ tenantId, providerName, providerSubscriptionId }, STILL_BILLED)
  }
  subscription.cancelAtPeriodEnd = state.cancelAtPeriodEnd
  subscription.pauseAtPeriodEnd = !state.cancelAtPeriodEnd
  await subscription.save()
}

/**
 * End the subscription a final event is about and announce it. Subscriptions created outside our
 * system are ignored.
 */
export async function endProviderSubscription(
  providerSubscriptionId: string,
  event: WebhookEventClaim,
  meta: Record<string, unknown>,
  trx: TransactionClientContract
): Promise<void> {
  const subscription = await findProviderSubscription(event.provider, providerSubscriptionId, trx)
  if (!subscription || !(await endSubscription(subscription, event, trx))) {
    return
  }
  announceSubscriptionCancelled(event.provider, subscription, meta, trx)
}

/**
 * End a subscription. Returns false when a later event already reported it active again.
 */
async function endSubscription(
  subscription: Subscription,
  event: WebhookEventClaim,
  trx: TransactionClientContract
): Promise<boolean> {
  if (subscription.status === 'active' && (await isOutdated(event, trx))) return false

  subscription.status = 'cancelled'
  subscription.pauseAtPeriodEnd = false
  await subscription.save()
  await ensureActiveSubscription(subscription.tenantId, trx)
  return true
}

/**
 * Announce a failed payment, with the tenant when its subscription is known. Access does not
 * change: the provider retries the payment and reports the status of the subscription separately.
 */
export async function reportPaymentFailure(
  provider: PaymentProviderName,
  failure: Omit<PaymentFailure, 'tenantId'>,
  trx: TransactionClientContract
): Promise<void> {
  const subscription = failure.subscriptionId
    ? await findProviderSubscription(provider, failure.subscriptionId, trx)
    : null
  announcePaymentFailed(provider, { ...failure, tenantId: subscription?.tenantId ?? null }, trx)
}

/**
 * Move the end of the paid period forward. Payment events can arrive after the event of a
 * later period, so they never move it back.
 */
export async function extendPaidPeriod(
  subscription: Subscription,
  periodEnd: DateTime | null
): Promise<void> {
  if (!periodEnd || (subscription.expiresAt && periodEnd <= subscription.expiresAt)) return
  subscription.expiresAt = periodEnd
  await subscription.save()
}

function isOutdated(event: WebhookEventClaim, trx: TransactionClientContract): Promise<boolean> {
  return ProcessedWebhookEvent.isOutdated(event, FINAL_EVENT_TYPES[event.provider], trx)
}

function findActiveRows(tenantId: number, trx: TransactionClientContract): Promise<Subscription[]> {
  return Subscription.query({ client: trx })
    .where('tenantId', tenantId)
    .where('status', 'active')
    .preload('tier')
}

async function cancelRows(rows: Subscription[]): Promise<void> {
  for (const row of rows) {
    row.markReplaced()
    await row.save()
  }
}

/**
 * Give the tenant the free tier if there is one, unless another subscription is already active
 */
async function ensureActiveSubscription(
  tenantId: number,
  trx: TransactionClientContract
): Promise<void> {
  const activeRows = await findActiveRows(tenantId, trx)
  if (activeRows.length === 0) {
    await Subscription.downgradeTenantToFree(tenantId, trx)
  }
}
