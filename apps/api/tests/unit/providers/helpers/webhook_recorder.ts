import sinon from 'sinon'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { hookRegistry } from '@saas/plugins-core'
import PaymentCustomer from '#models/payment_customer'
import Price from '#models/price'
import ProcessedWebhookEvent, { type WebhookEventClaim } from '#models/processed_webhook_event'
import Subscription from '#models/subscription'
import { auditEventEmitter, type EmitOptions } from '#services/audit_event_emitter'

export interface WebhookRecording {
  /** Everything the webhook did, in order */
  steps: string[]
  claims: WebhookEventClaim[]
  /** Values of the subscription rows it created */
  created: Array<Record<string, unknown>>
  /** Provider price IDs it looked up */
  prices: string[]
  audits: EmitOptions[]
  hooks: Array<{ hook: string; payload: Record<string, unknown> }>
  /** Whether a later event was already processed; false unless a test says otherwise */
  isOutdated: sinon.SinonStub
}

export const LOCAL_TIER_ID = 2

/** A row as the database returns it, whose changes are recorded */
export function localSubscription(
  recording: WebhookRecording,
  values: Partial<Subscription>
): Subscription {
  const row = Object.assign(new Subscription(), { id: 55, ...values })
  sinon.stub(row, 'save').callsFake(async () => {
    recording.steps.push(`save ${row.status}`)
    return row
  })
  return row
}

/**
 * Replace the database, the audit log and the plugin hooks by recorders, so that a webhook runs
 * through the real provider and the real subscription rules. Callers must call sinon.restore().
 *
 * @param findRow - The local row of the provider subscription, if there is one
 */
export function recordWebhooks(
  findRow: (recording: WebhookRecording) => Subscription | null = () => null
): WebhookRecording {
  const recording: WebhookRecording = {
    steps: [],
    claims: [],
    created: [],
    prices: [],
    audits: [],
    hooks: [],
    isOutdated: sinon.stub(ProcessedWebhookEvent, 'isOutdated').resolves(false),
  }
  const { steps } = recording
  const row = findRow(recording)

  const afterCommit: Array<() => unknown> = []
  const trx = {
    rawQuery: async (sql: string, [value]: string[] = []) => {
      if (sql.includes('advisory')) steps.push(`lock ${value}`)
      else if (sql.includes('app.tenant_id')) steps.push(`tenant context ${value ?? 'system'}`)
    },
    after: (_event: string, callback: () => unknown) => afterCommit.push(callback),
  } as unknown as TransactionClientContract
  sinon.stub(db, 'transaction').callsFake((async (
    callback: (client: TransactionClientContract) => Promise<unknown>
  ) => {
    const result = await callback(trx)
    steps.push('commit')
    for (const run of afterCommit.splice(0)) await run()
    return result
  }) as typeof db.transaction)

  sinon.stub(ProcessedWebhookEvent, 'claim').callsFake(async (event) => {
    recording.claims.push(event)
    return true
  })
  sinon.stub(ProcessedWebhookEvent, 'hasProcessedType').resolves(false)

  // A query for one row finds the provider subscription; a query for several finds no active one
  sinon.stub(Subscription, 'query').callsFake((() => {
    const query = {
      where: () => query,
      whereNotNull: () => query,
      forUpdate: () => query,
      preload: () => query,
      first: async () => {
        steps.push('find subscription')
        return row
      },
      then: (resolve: (rows: Subscription[]) => unknown) => resolve([]),
    }
    return query
  }) as unknown as typeof Subscription.query)
  sinon.stub(Subscription, 'create').callsFake(async (values) => {
    steps.push('create subscription')
    recording.created.push(values as Record<string, unknown>)
    return Object.assign(new Subscription(), { id: 56, ...values })
  })
  sinon.stub(Subscription, 'downgradeTenantToFree').callsFake(async (tenantId) => {
    steps.push(`free tier for ${tenantId}`)
    return new Subscription()
  })
  sinon.stub(PaymentCustomer, 'upsertByTenant').callsFake(async (tenantId, provider, customer) => {
    steps.push(`customer ${customer} of ${tenantId} at ${provider}`)
  })
  sinon.stub(Price, 'findByProviderPriceId').callsFake(async (_provider, priceId) => {
    recording.prices.push(priceId)
    const price = { unitAmount: 999, currency: 'usd', interval: 'month' }
    return { ...price, product: { tierId: LOCAL_TIER_ID } } as unknown as Price
  })

  sinon.stub(auditEventEmitter, 'emit').callsFake((event) => {
    steps.push(`audit ${event.type}`)
    recording.audits.push(event)
  })
  sinon.stub(hookRegistry, 'doAction').callsFake(async (hook, payload) => {
    steps.push(`hook ${hook}`)
    recording.hooks.push({ hook, payload: payload as Record<string, unknown> })
  })
  return recording
}
