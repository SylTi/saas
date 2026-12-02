/**
 * Notes Plugin - Demo credit pack
 *
 * Shows how a plugin sells a one-off purchase through the host billing
 * service: the pack is declared in plugin.meta.json (`purchasables`), the host
 * runs the checkout and the payment webhook, and these handlers credit (or,
 * on refund, debit) the tenant balance inside the webhook transaction.
 */

import {
  computeRefundClawback,
  type PluginPurchaseDTO,
  type PluginPurchaseFulfillmentContext,
  type PluginPurchaseRefundDTO,
} from '@saas/plugins-core'

/**
 * Credits granted per purchasable SKU (must match plugin.meta.json).
 */
export const NOTES_CREDIT_PACKS: Readonly<Record<string, number>> = {
  'notes-credits-100': 100,
}

type DbQueryResult<T> = { rows: T[] }

export interface CreditsDbClient {
  rawQuery<T = unknown>(sql: string, bindings?: unknown[]): Promise<DbQueryResult<T>>
}

function creditsForSku(sku: string): number {
  const credits = NOTES_CREDIT_PACKS[sku]
  if (credits === undefined) {
    throw new Error(`[notes] Unknown credit pack "${sku}"`)
  }
  return credits
}

/**
 * Add `delta` credits to the tenant balance (negative to debit) and return
 * the new balance. The balance never goes below zero: credits already spent
 * are not reclaimed.
 */
export async function adjustCreditBalance(
  db: CreditsDbClient,
  tenantId: number,
  delta: number
): Promise<number> {
  const result = await db.rawQuery<{ balance: number }>(
    `INSERT INTO plugin_notes_credit_balances (tenant_id, balance, updated_at)
     VALUES (?, GREATEST(?::int, 0), NOW())
     ON CONFLICT (tenant_id)
     DO UPDATE SET balance = GREATEST(plugin_notes_credit_balances.balance + ?::int, 0),
                   updated_at = NOW()
     RETURNING balance`,
    [tenantId, delta, delta]
  )
  return result.rows[0].balance
}

export async function getCreditBalance(db: CreditsDbClient, tenantId: number): Promise<number> {
  const result = await db.rawQuery<{ balance: number }>(
    `SELECT balance FROM plugin_notes_credit_balances WHERE tenant_id = ? LIMIT 1`,
    [tenantId]
  )
  return result.rows[0]?.balance ?? 0
}

/**
 * `billing.onPurchaseCompleted` handler: credit the purchased pack.
 */
export async function grantPurchasedCredits(
  purchase: PluginPurchaseDTO,
  context: PluginPurchaseFulfillmentContext
): Promise<void> {
  const credits = creditsForSku(purchase.sku)
  await adjustCreditBalance(context.tenantDb as CreditsDbClient, purchase.tenantId, credits)
}

/**
 * `billing.onPurchaseRefunded` handler: take back the refunded share of the pack.
 */
export async function revokeRefundedCredits(
  refund: PluginPurchaseRefundDTO,
  context: PluginPurchaseFulfillmentContext
): Promise<void> {
  const credits = computeRefundClawback(creditsForSku(refund.purchase.sku), refund)
  if (credits > 0) {
    await adjustCreditBalance(
      context.tenantDb as CreditsDbClient,
      refund.purchase.tenantId,
      -credits
    )
  }
}
