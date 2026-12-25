/** Partial unique index: one active subscription per tenant */
const ACTIVE_SUBSCRIPTION_INDEX = 'subscriptions_one_active_per_tenant'

function isActiveSubscriptionConflict(error: unknown): boolean {
  const { code, constraint } = (error ?? {}) as { code?: string; constraint?: string }
  return code === '23505' && constraint === ACTIVE_SUBSCRIPTION_INDEX
}

/**
 * Run a transaction that replaces the active subscription of a tenant. When another transaction
 * activated a subscription at the same moment, run it again: it then sees that one and replaces it.
 */
export async function retryOnActiveSubscriptionConflict<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (!isActiveSubscriptionConflict(error)) throw error
    return run()
  }
}
