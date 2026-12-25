import { test } from '@japa/runner'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import { hookRegistry, type PluginPurchaseRefundedHandler } from '@saas/plugins-core'
import PluginPurchase from '#models/plugin_purchase'
import PluginPurchaseRefund from '#models/plugin_purchase_refund'
import { auditEventEmitter } from '#services/audit_event_emitter'
import { PluginPurchaseRefundService } from '#services/plugin_purchases/plugin_purchase_refund_service'
import {
  PluginHandlerRegistry,
  type RefundHandlerRegistry,
} from '#services/plugin_purchases/purchase_handler_registry'
import type { ProviderRefund } from '#services/plugin_purchases/provider_refund_extractors'

function buildPurchase(refundedAmount: number): PluginPurchase {
  const purchase = new PluginPurchase()
  purchase.merge({
    id: 77,
    tenantId: 5,
    pluginId: 'shop',
    sku: 'credits-500',
    purchasablePriceId: 8,
    provider: 'stripe',
    providerPaymentId: 'cs_1',
    providerPaymentReference: 'pi_1',
    amount: 2000,
    currency: 'usd',
    purchasedByUserId: 21,
    completedAt: DateTime.fromISO('2026-12-01T10:00:00.000Z'),
    refundedAmount,
    refundedAt: null,
  })
  return purchase
}

function stripeRefund(total: number): ProviderRefund {
  return {
    provider: 'stripe',
    markedAsPurchase: false,
    lookup: 'providerPaymentReference',
    paymentKey: 'pi_1',
    providerRefundId: `ch_1:refunded:${total}`,
    refunded: { kind: 'cumulative', total },
  }
}

test.group('PluginPurchaseRefundService', (group) => {
  const sandbox = sinon.createSandbox()
  let handlers: RefundHandlerRegistry
  let service: PluginPurchaseRefundService
  let trx: { rawQuery: sinon.SinonStub; after: sinon.SinonStub }
  let purchase: PluginPurchase | null
  let existingRefund: unknown
  let purchaseQuery: { where: sinon.SinonStub; forUpdate: sinon.SinonStub }
  let createRefund: sinon.SinonStub
  let saveStub: sinon.SinonStub

  function usePurchase(refundedAmount: number): PluginPurchase {
    const current = buildPurchase(refundedAmount)
    sandbox.stub(current, 'useTransaction').returns(current)
    saveStub = sandbox.stub(current, 'save').resolves(current)
    purchase = current
    return current
  }

  group.each.setup(() => {
    handlers = new PluginHandlerRegistry('refund')
    service = new PluginPurchaseRefundService(handlers)
    trx = { rawQuery: sandbox.stub().resolves(), after: sandbox.stub() }
    purchase = null
    existingRefund = null

    purchaseQuery = {
      where: sandbox.stub().returnsThis(),
      forUpdate: sandbox.stub().returnsThis(),
    }
    Object.assign(purchaseQuery, {
      first: sandbox.stub().callsFake(async () => purchase),
      firstOrFail: sandbox.stub().callsFake(async () => purchase),
    })
    sandbox.stub(PluginPurchase, 'query').returns(purchaseQuery as never)

    sandbox.stub(PluginPurchaseRefund, 'query').returns({
      where: sandbox.stub().returnsThis(),
      first: sandbox.stub().callsFake(async () => existingRefund),
    } as never)
    createRefund = sandbox
      .stub(PluginPurchaseRefund, 'create')
      .callsFake(async (values: Partial<PluginPurchaseRefund>) => {
        const record = new PluginPurchaseRefund()
        record.merge({ ...values, id: 3 })
        return record
      })
    sandbox.stub(auditEventEmitter, 'emit')
    sandbox.stub(hookRegistry, 'doAction').resolves()
  })

  group.each.teardown(() => {
    sandbox.restore()
  })

  test('records a partial refund and hands it to the plugin under tenant RLS', async ({
    assert,
  }) => {
    const current = usePurchase(0)
    const handler = sandbox.stub().resolves()
    handlers.register('shop', handler)

    const outcome = await service.refund(stripeRefund(500), trx as never)

    assert.equal(outcome, 'refunded')
    assert.deepEqual(
      trx.rawQuery.getCalls().map((call) => call.args[1]?.[0] ?? call.args[0]),
      [
        "SELECT set_config('app.user_id', '0', true)",
        "SELECT set_config('app.tenant_id', '0', true)",
        '5',
      ],
      'purchase is found as system, then locked and refunded under its tenant'
    )
    assert.include(
      trx.rawQuery.lastCall.args[0],
      "set_config('app.user_id', '', true)",
      'the plugin handler never gets the system identity'
    )
    assert.isTrue(purchaseQuery.where.calledWith('providerPaymentReference', 'pi_1'))
    assert.isTrue(purchaseQuery.forUpdate.calledOnce)
    assert.deepInclude(createRefund.firstCall.args[0], {
      tenantId: 5,
      pluginPurchaseId: 77,
      provider: 'stripe',
      providerRefundId: 'ch_1:refunded:500',
      amount: 500,
    })
    assert.equal(current.refundedAmount, 500)
    assert.isNotNull(current.refundedAt)
    assert.isTrue(saveStub.calledOnce)

    const [dto, context] = handler.firstCall.args as Parameters<PluginPurchaseRefundedHandler>
    assert.equal(dto.amount, 500)
    assert.isFalse(dto.fullyRefunded)
    assert.equal(dto.purchase.refundedAmount, 500)
    assert.strictEqual(context.tenantDb, trx)
    assert.isTrue(
      (hookRegistry.doAction as sinon.SinonStub).notCalled,
      'nothing is announced before the webhook transaction commits'
    )
    trx.after.withArgs('commit').firstCall.args[1]()
    assert.isTrue(
      (hookRegistry.doAction as sinon.SinonStub).calledWithMatch('billing:purchase_refunded', {
        tenantId: 5,
        purchaseId: 77,
        amount: 500,
        fullyRefunded: false,
      })
    )
  })

  test('refunds only the new part of a cumulative total', async ({ assert }) => {
    usePurchase(500)
    const handler = sandbox.stub().resolves()
    handlers.register('shop', handler)

    await service.refund(stripeRefund(2000), trx as never)

    const [dto] = handler.firstCall.args as Parameters<PluginPurchaseRefundedHandler>
    assert.equal(dto.amount, 1500)
    assert.equal(dto.purchase.refundedAmount, 2000)
    assert.isTrue(dto.fullyRefunded)
  })

  test('uses the increment amount for per-refund providers', async ({ assert }) => {
    usePurchase(300)
    const handler = sandbox.stub().resolves()
    handlers.register('shop', handler)

    await service.refund(
      {
        provider: 'paddle',
        markedAsPurchase: false,
        lookup: 'providerPaymentId',
        paymentKey: 'txn_1',
        providerRefundId: 'adj_1',
        refunded: { kind: 'increment', amount: 400 },
      },
      trx as never
    )

    assert.isTrue(purchaseQuery.where.calledWith('providerPaymentId', 'txn_1'))
    const [dto] = handler.firstCall.args as Parameters<PluginPurchaseRefundedHandler>
    assert.equal(dto.amount, 400)
    assert.equal(dto.purchase.refundedAmount, 700)
  })

  test('skips a refund that was already recorded', async ({ assert }) => {
    usePurchase(500)
    existingRefund = { id: 1 }
    const handler = sandbox.stub().resolves()
    handlers.register('shop', handler)

    const outcome = await service.refund(stripeRefund(500), trx as never)

    assert.equal(outcome, 'duplicate')
    assert.isTrue(createRefund.notCalled)
    assert.isTrue(handler.notCalled)
  })

  test('skips a cumulative total that is not above what was recorded', async ({ assert }) => {
    usePurchase(500)
    const handler = sandbox.stub().resolves()
    handlers.register('shop', handler)

    const outcome = await service.refund(stripeRefund(400), trx as never)

    assert.equal(outcome, 'duplicate')
    assert.isTrue(createRefund.notCalled)
    assert.isTrue(handler.notCalled)
  })

  test('ignores refunds that match no recorded purchase', async ({ assert }) => {
    const outcome = await service.refund(stripeRefund(500), trx as never)

    assert.equal(outcome, 'unknown_purchase')
    assert.isTrue(createRefund.notCalled)
  })

  test('records the refund when the plugin has no refund handler', async ({ assert }) => {
    const current = usePurchase(0)

    const outcome = await service.refund(stripeRefund(2000), trx as never)

    assert.equal(outcome, 'refunded')
    assert.isTrue(createRefund.calledOnce)
    assert.equal(current.refundedAmount, 2000)
  })

  test('propagates handler failures so the webhook transaction rolls back', async ({ assert }) => {
    usePurchase(0)
    handlers.register('shop', sandbox.stub().rejects(new Error('clawback failed')))

    await assert.rejects(() => service.refund(stripeRefund(500), trx as never), 'clawback failed')
    assert.isTrue((hookRegistry.doAction as sinon.SinonStub).notCalled)
  })
})

test.group('PluginPurchase refund state', () => {
  test('is fully refunded once refunds cover the amount', ({ assert }) => {
    assert.isFalse(buildPurchase(0).isFullyRefunded)
    assert.isFalse(buildPurchase(1999).isFullyRefunded)
    assert.isTrue(buildPurchase(2000).isFullyRefunded)
  })

  test('treats any refund of an unknown amount as a full refund', ({ assert }) => {
    const purchase = buildPurchase(100)
    purchase.amount = null
    assert.isTrue(purchase.isFullyRefunded)
  })
})
