import sinon from 'sinon'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import ProcessedWebhookEvent from '#models/processed_webhook_event'
import type { PaymentProvider } from '#services/types/payment_provider'

/**
 * Deliver a signed payload to the real handleWebhook() of a provider, without a database, and
 * return the names of the handlers it was routed to. Callers must call sinon.restore().
 */
export async function routedHandlers(
  provider: PaymentProvider,
  rawPayload: string,
  signature: string
): Promise<string[]> {
  const trx = {
    rawQuery: sinon.stub().resolves(),
    after: sinon.stub(),
  } as unknown as TransactionClientContract
  sinon
    .stub(db, 'transaction')
    .callsFake((async (callback: (client: TransactionClientContract) => Promise<unknown>) =>
      callback(trx)) as typeof db.transaction)
  sinon.stub(ProcessedWebhookEvent, 'claim').resolves(true)

  const called: string[] = []
  const target = provider as unknown as Record<string, unknown>
  for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(provider))) {
    if (name.startsWith('handle') && name !== 'handleWebhook') {
      target[name] = async () => {
        called.push(name)
      }
    }
  }

  await provider.handleWebhook({ id: '', type: '', data: {}, rawPayload, signature })
  sinon.restore()
  return called
}
