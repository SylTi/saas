import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import {
  pluginRegistry,
  type PluginManifest,
  type PluginPurchaseRefundDTO,
} from '@saas/plugins-core'
import { loadPluginManifest, serverPluginLoaders } from '@saas/config/plugins/server'
import type PluginPurchasablePrice from '#models/plugin_purchasable_price'
import {
  purchaseHandlerRegistry,
  refundHandlerRegistry,
} from '#services/plugin_purchases/purchase_handler_registry'
import { createPluginBillingService } from '#services/plugins/plugin_billing_service'
import { truncateAllTables } from '../bootstrap.js'
import {
  adminDb,
  chargeRefundedEvent,
  checkoutSessionEvent,
  createStripePurchasePrice,
  createTenant,
  postStripeWebhook,
  purchaseRows,
  refundRows,
  uniqueId,
} from './helpers/plugin_purchase_fixtures.js'

const PLUGIN_ID = 'refund-test'
const AMOUNT = 2000

type PaidPurchase = { tenantId: number; paymentIntentId: string; chargeId: string }

/**
 * Pay a purchase through a signed checkout.session.completed webhook.
 */
async function payPurchase(price: PluginPurchasablePrice, amount: number): Promise<PaidPurchase> {
  const { tenant, owner } = await createTenant()
  const paymentIntentId = `pi_test_${uniqueId()}`
  const response = await postStripeWebhook(
    checkoutSessionEvent({
      eventId: `evt_${uniqueId()}`,
      type: 'checkout.session.completed',
      sessionId: `cs_test_${uniqueId()}`,
      tenantId: tenant.id,
      priceId: price.id,
      buyerId: owner.id,
      paymentStatus: 'paid',
      amountTotal: amount,
      paymentIntentId,
    })
  )
  if (response.status !== 200) {
    throw new Error(`Purchase webhook failed: ${response.status}`)
  }
  return { tenantId: tenant.id, paymentIntentId, chargeId: `ch_test_${uniqueId()}` }
}

async function recordedRefundedAmount(): Promise<number> {
  const [purchase] = await purchaseRows()
  return Number(purchase.refunded_amount)
}

function refundEvent(paid: PaidPurchase, amount: number, amountRefunded: number): string {
  return chargeRefundedEvent({
    eventId: `evt_${uniqueId()}`,
    chargeId: paid.chargeId,
    paymentIntentId: paid.paymentIntentId,
    amount,
    amountRefunded,
  })
}

test.group('Plugin purchases - Stripe refunds', (group) => {
  let unregister: Array<() => void> = []
  let price: PluginPurchasablePrice

  group.each.setup(async () => {
    await truncateAllTables()
    price = await createStripePurchasePrice({
      pluginId: PLUGIN_ID,
      sku: 'credits-500',
      providerPriceId: 'price_test_refund_credits',
      unitAmount: AMOUNT,
    })
    unregister = [purchaseHandlerRegistry.register(PLUGIN_ID, async () => {})]
  })

  group.each.teardown(() => {
    unregister.forEach((fn) => fn())
  })

  function onRefund(handler: (refund: PluginPurchaseRefundDTO, tenantDb: unknown) => void): void {
    unregister.push(
      refundHandlerRegistry.register(PLUGIN_ID, async (refund, { tenantDb }) => {
        handler(refund, tenantDb)
      })
    )
  }

  test('records partial then full refunds once each, under the purchase tenant', async ({
    assert,
  }) => {
    const paid = await payPurchase(price, AMOUNT)
    const received: Array<{ refund: PluginPurchaseRefundDTO; rlsTenantId: string }> = []
    unregister.push(
      refundHandlerRegistry.register(PLUGIN_ID, async (refund, { tenantDb }) => {
        const trx = tenantDb as { rawQuery: typeof db.rawQuery }
        const result = await trx.rawQuery("SELECT current_setting('app.tenant_id', true) AS tenant")
        received.push({ refund, rlsTenantId: result.rows[0].tenant })
      })
    )

    const partial = refundEvent(paid, AMOUNT, 500)
    const first = await postStripeWebhook(partial)
    assert.equal(first.status, 200)
    const redelivered = await postStripeWebhook(partial)
    assert.isFalse(redelivered.body.data.processed)
    const sibling = await postStripeWebhook(refundEvent(paid, AMOUNT, 500))
    assert.equal(sibling.status, 200, 'same cumulative total in a new event is a duplicate')
    const full = await postStripeWebhook(refundEvent(paid, AMOUNT, AMOUNT))
    assert.equal(full.status, 200)

    assert.deepEqual(
      received.map(({ refund }) => [
        refund.amount,
        refund.purchase.refundedAmount,
        refund.fullyRefunded,
      ]),
      [
        [500, 500, false],
        [1500, AMOUNT, true],
      ]
    )
    assert.isTrue(received.every(({ rlsTenantId }) => rlsTenantId === String(paid.tenantId)))

    const [purchase] = await purchaseRows()
    assert.equal(purchase.refunded_amount, AMOUNT)
    assert.isNotNull(purchase.refunded_at)
    assert.equal(purchase.provider_payment_reference, paid.paymentIntentId)

    const refunds = await refundRows()
    assert.deepEqual(
      refunds.map((row) => [row.tenant_id, row.plugin_purchase_id, row.amount]),
      [
        [paid.tenantId, purchase.id, 500],
        [paid.tenantId, purchase.id, 1500],
      ]
    )
  })

  test('ignores refunded charges that belong to no plugin purchase', async ({ assert }) => {
    let calls = 0
    onRefund(() => {
      calls++
    })

    const response = await postStripeWebhook(
      chargeRefundedEvent({
        eventId: `evt_${uniqueId()}`,
        chargeId: `ch_sub_${uniqueId()}`,
        paymentIntentId: `pi_sub_${uniqueId()}`,
        amount: 1000,
        amountRefunded: 1000,
      })
    )

    assert.equal(response.status, 200)
    assert.equal(calls, 0)
    assert.lengthOf(await refundRows(), 0)
  })

  test('rolls back when the clawback fails, then applies it on retry', async ({ assert }) => {
    const paid = await payPurchase(price, AMOUNT)
    const payload = refundEvent(paid, AMOUNT, AMOUNT)
    unregister.push(
      refundHandlerRegistry.register(PLUGIN_ID, async () => {
        throw new Error('credits table unavailable')
      })
    )

    const failed = await postStripeWebhook(payload)
    assert.equal(failed.status, 400)
    assert.lengthOf(await refundRows(), 0)
    assert.equal(await recordedRefundedAmount(), 0)

    unregister.pop()?.()
    let applied = 0
    onRefund(() => {
      applied++
    })
    const retried = await postStripeWebhook(payload)
    assert.equal(retried.status, 200)
    assert.equal(applied, 1)
    assert.lengthOf(await refundRows(), 1)
    assert.equal(await recordedRefundedAmount(), AMOUNT)
  })

  test('records the refund when the plugin registered no refund handler', async ({ assert }) => {
    const paid = await payPurchase(price, AMOUNT)

    const response = await postStripeWebhook(refundEvent(paid, AMOUNT, AMOUNT))

    assert.equal(response.status, 200)
    assert.lengthOf(await refundRows(), 1)
    assert.equal(await recordedRefundedAmount(), AMOUNT)
  })
})

/**
 * Register the real notes plugin (built package) with the host billing
 * service, as plugin boot does. Routes are not mounted here.
 */
async function registerNotesPlugin(): Promise<void> {
  const manifest = (await loadPluginManifest('notes')) as PluginManifest
  pluginRegistry.register(manifest)
  pluginRegistry.grantCapabilities('notes', ['app:billing:purchase'])

  const notes = (await serverPluginLoaders.notes()) as {
    register: (context: Record<string, unknown>) => Promise<void>
  }
  const noRoute = async (): Promise<void> => {}
  await notes.register({
    pluginId: 'notes',
    manifest,
    routes: { get: noRoute, post: noRoute, put: noRoute, delete: noRoute },
    billing: createPluginBillingService({ pluginId: 'notes', manifest }),
    hooks: { registerFilter: () => {} },
  })
}

test.group('Notes demo plugin - credit pack', (group) => {
  const NOTES_PACK_AMOUNT = 500
  let price: PluginPurchasablePrice

  group.each.setup(async () => {
    await truncateAllTables()
    price = await createStripePurchasePrice({
      pluginId: 'notes',
      sku: 'notes-credits-100',
      providerPriceId: 'price_test_notes_credits_100',
      unitAmount: NOTES_PACK_AMOUNT,
    })
    await registerNotesPlugin()
  })

  group.each.teardown(() => {
    purchaseHandlerRegistry.unregister('notes')
    refundHandlerRegistry.unregister('notes')
    pluginRegistry.unregister('notes')
  })

  async function balanceOf(tenantId: number): Promise<number | null> {
    const row = await adminDb()
      .from('plugin_notes_credit_balances')
      .where('tenant_id', tenantId)
      .first()
    return row ? Number(row.balance) : null
  }

  test('credits the pack on payment and claws it back on refunds', async ({ assert }) => {
    const paid = await payPurchase(price, NOTES_PACK_AMOUNT)
    assert.equal(await balanceOf(paid.tenantId), 100)

    await postStripeWebhook(refundEvent(paid, NOTES_PACK_AMOUNT, 125))
    assert.equal(await balanceOf(paid.tenantId), 75, 'a quarter refunded takes back 25 credits')

    await postStripeWebhook(refundEvent(paid, NOTES_PACK_AMOUNT, NOTES_PACK_AMOUNT))
    assert.equal(await balanceOf(paid.tenantId), 0)
  })

  test('never takes the balance below zero', async ({ assert }) => {
    const paid = await payPurchase(price, NOTES_PACK_AMOUNT)
    await adminDb()
      .from('plugin_notes_credit_balances')
      .where('tenant_id', paid.tenantId)
      .update({ balance: 30 })

    await postStripeWebhook(refundEvent(paid, NOTES_PACK_AMOUNT, NOTES_PACK_AMOUNT))

    assert.equal(await balanceOf(paid.tenantId), 0)
  })
})
