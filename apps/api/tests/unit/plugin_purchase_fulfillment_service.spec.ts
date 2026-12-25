import { test } from '@japa/runner'
import sinon from 'sinon'
import { hookRegistry, type PluginPurchaseDTO } from '@saas/plugins-core'
import PluginPurchasablePrice from '#models/plugin_purchasable_price'
import PluginPurchase from '#models/plugin_purchase'
import { auditEventEmitter } from '#services/audit_event_emitter'
import {
  PluginPurchaseFulfillmentService,
  PurchaseFulfillmentError,
} from '#services/plugin_purchases/plugin_purchase_fulfillment_service'
import {
  PluginHandlerRegistry,
  type PurchaseHandlerRegistry,
} from '#services/plugin_purchases/purchase_handler_registry'
import type { ProviderPurchase } from '#services/plugin_purchases/provider_purchase_extractors'

const PURCHASE_DTO: PluginPurchaseDTO = {
  id: 77,
  tenantId: 5,
  pluginId: 'shop',
  sku: 'credits-500',
  provider: 'stripe',
  providerPaymentId: 'cs_1',
  amount: 1999,
  currency: 'usd',
  purchasedByUserId: 21,
  completedAt: '2026-12-02T10:00:00.000Z',
  refundedAmount: 0,
}

function buildPurchase(overrides: Partial<ProviderPurchase> = {}): ProviderPurchase {
  return {
    metadata: { tenantId: 5, purchasablePriceId: 8, purchasedByUserId: 21 },
    provider: 'stripe',
    providerPaymentId: 'cs_1',
    providerPaymentReference: 'pi_1',
    providerPriceId: null,
    amount: 1999,
    currency: 'usd',
    paid: true,
    ...overrides,
  }
}

test.group('PluginPurchaseFulfillmentService', (group) => {
  const sandbox = sinon.createSandbox()
  let handlers: PurchaseHandlerRegistry
  let service: PluginPurchaseFulfillmentService
  let trx: { rawQuery: sinon.SinonStub; after: sinon.SinonStub }
  let existingPurchase: unknown
  let createStub: sinon.SinonStub

  group.each.setup(() => {
    handlers = new PluginHandlerRegistry('purchase')
    service = new PluginPurchaseFulfillmentService(handlers)
    trx = { rawQuery: sandbox.stub().resolves(), after: sandbox.stub() }
    existingPurchase = null

    sandbox.stub(PluginPurchasablePrice, 'findForWebhook').resolves({
      id: 8,
      pluginId: 'shop',
      sku: 'credits-500',
      provider: 'stripe',
      providerPriceId: 'price_500',
    } as unknown as PluginPurchasablePrice)

    const existingQuery = {
      where: sandbox.stub().returnsThis(),
      first: sandbox.stub().callsFake(async () => existingPurchase),
    }
    sandbox.stub(PluginPurchase, 'query').returns(existingQuery as never)
    createStub = sandbox.stub(PluginPurchase, 'create').resolves({
      ...PURCHASE_DTO,
      toPluginDTO: () => PURCHASE_DTO,
    } as unknown as PluginPurchase)
    sandbox.stub(auditEventEmitter, 'emit')
    sandbox.stub(hookRegistry, 'doAction').resolves()
  })

  group.each.teardown(() => {
    sandbox.restore()
  })

  test('records the purchase and runs the plugin handler in the webhook transaction', async ({
    assert,
  }) => {
    const handler = sandbox.stub().resolves()
    handlers.register('shop', handler)

    const outcome = await service.fulfill(buildPurchase(), trx as never)

    assert.equal(outcome, 'fulfilled')
    assert.deepEqual(
      trx.rawQuery.args,
      [["SELECT set_config('app.tenant_id', ?, true), set_config('app.user_id', '', true)", ['5']]],
      'tenant RLS context, without the system identity, must be set before writing'
    )
    assert.deepInclude(createStub.firstCall.args[0], {
      tenantId: 5,
      pluginId: 'shop',
      sku: 'credits-500',
      purchasablePriceId: 8,
      provider: 'stripe',
      providerPaymentId: 'cs_1',
      providerPaymentReference: 'pi_1',
      purchasedByUserId: 21,
      refundedAmount: 0,
    })
    assert.deepEqual(createStub.firstCall.args[1], { client: trx })
    assert.isTrue(handler.calledOnceWith(PURCHASE_DTO, { tenantDb: trx }))
    assert.isTrue(
      (hookRegistry.doAction as sinon.SinonStub).notCalled,
      'nothing is announced before the webhook transaction commits'
    )
    trx.after.withArgs('commit').firstCall.args[1]()
    assert.isTrue(
      (hookRegistry.doAction as sinon.SinonStub).calledWithMatch('billing:purchase_completed', {
        tenantId: 5,
        pluginId: 'shop',
        sku: 'credits-500',
      })
    )
  })

  test('does nothing for unpaid purchases', async ({ assert }) => {
    const handler = sandbox.stub().resolves()
    handlers.register('shop', handler)

    const outcome = await service.fulfill(buildPurchase({ paid: false }), trx as never)

    assert.equal(outcome, 'not_paid')
    assert.isTrue(createStub.notCalled)
    assert.isTrue(handler.notCalled)
  })

  test('skips purchases already recorded for the same payment', async ({ assert }) => {
    const handler = sandbox.stub().resolves()
    handlers.register('shop', handler)
    existingPurchase = { id: 1 }

    const outcome = await service.fulfill(buildPurchase(), trx as never)

    assert.equal(outcome, 'duplicate')
    assert.isTrue(createStub.notCalled)
    assert.isTrue(handler.notCalled)
  })

  test('fails without recording when no handler is registered', async ({ assert }) => {
    await assert.rejects(
      () => service.fulfill(buildPurchase(), trx as never),
      'No purchase handler registered for plugin "shop"'
    )
    assert.isTrue(createStub.notCalled)
  })

  test('propagates handler failures so the webhook transaction rolls back', async ({ assert }) => {
    handlers.register('shop', sandbox.stub().rejects(new Error('credit write failed')))

    await assert.rejects(
      () => service.fulfill(buildPurchase(), trx as never),
      'credit write failed'
    )
    assert.isTrue((hookRegistry.doAction as sinon.SinonStub).notCalled)
  })

  test('rejects unknown purchasable prices', async ({ assert }) => {
    ;(PluginPurchasablePrice.findForWebhook as sinon.SinonStub).resolves(null)

    await assert.rejects(
      () => service.fulfill(buildPurchase(), trx as never),
      PurchaseFulfillmentError
    )
  })

  test('rejects a price that belongs to another provider', async ({ assert }) => {
    await assert.rejects(
      () => service.fulfill(buildPurchase({ provider: 'paddle' }), trx as never),
      'Purchasable price 8 belongs to provider "stripe", not "paddle"'
    )
  })

  test('rejects a purchased item that does not match the stored price', async ({ assert }) => {
    await assert.rejects(
      () => service.fulfill(buildPurchase({ providerPriceId: 'price_other' }), trx as never),
      'Purchased item "price_other" does not match purchasable price 8'
    )
  })
})

test.group('PluginHandlerRegistry', () => {
  test('keeps one handler per plugin and unregisters only its own handler', ({ assert }) => {
    const registry: PurchaseHandlerRegistry = new PluginHandlerRegistry('purchase')
    const first = async (): Promise<void> => {}
    const second = async (): Promise<void> => {}

    const unregisterFirst = registry.register('shop', first)
    registry.register('shop', second)
    unregisterFirst()

    assert.strictEqual(registry.get('shop'), second)
    assert.isNull(registry.get('other'))
  })
})
