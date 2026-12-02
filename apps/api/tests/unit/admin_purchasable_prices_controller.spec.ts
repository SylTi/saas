import { test } from '@japa/runner'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import { pluginRegistry, type PluginRuntimeState } from '@saas/plugins-core'
import AdminPurchasablePricesController from '#controllers/admin_purchasable_prices_controller'
import PluginPurchasablePrice from '#models/plugin_purchasable_price'

const CREATE_BODY = {
  pluginId: 'shop',
  sku: 'credits-500',
  provider: 'stripe',
  providerPriceId: 'price_500',
  currency: 'USD',
  unitAmount: 1999,
}

type PriceRecordStub = Record<string, unknown> & {
  unitAmount: number
  isActive: boolean
  providerPriceId: string
  save: sinon.SinonStub
  delete: sinon.SinonStub
}

function createPriceRecord(overrides: Record<string, unknown> = {}): PriceRecordStub {
  return {
    id: 8,
    pluginId: 'shop',
    sku: 'credits-500',
    provider: 'stripe',
    providerPriceId: 'price_500',
    currency: 'usd',
    unitAmount: 1999,
    isActive: true,
    createdAt: DateTime.fromISO('2026-12-01T00:00:00.000Z', { zone: 'utc' }),
    updatedAt: null,
    save: sinon.stub().resolves(),
    delete: sinon.stub().resolves(),
    ...overrides,
  }
}

test.group('AdminPurchasablePricesController', (group) => {
  const sandbox = sinon.createSandbox()
  let conflictRow: unknown
  let queryBuilder: Record<string, sinon.SinonStub>

  group.each.setup(() => {
    conflictRow = null
    queryBuilder = {
      where: sandbox.stub().returnsThis(),
      whereNot: sandbox.stub().returnsThis(),
      orderBy: sandbox.stub().returnsThis(),
      first: sandbox.stub().callsFake(async () => conflictRow),
    }
    sandbox.stub(PluginPurchasablePrice, 'query').returns(queryBuilder as never)
    sandbox.stub(pluginRegistry, 'get').callsFake((pluginId: string) =>
      pluginId === 'shop'
        ? ({
            manifest: {
              pluginId: 'shop',
              purchasables: [{ sku: 'credits-500', displayName: '500 credits' }],
            },
          } as unknown as PluginRuntimeState)
        : undefined
    )
  })

  group.each.teardown(() => {
    sandbox.restore()
  })

  type MockCtx = {
    params: Record<string, unknown>
    request: { validateUsing: sinon.SinonStub }
    response: Record<'json' | 'created' | 'badRequest' | 'conflict', sinon.SinonStub>
  }

  function createCtx(body: Record<string, unknown>, params: Record<string, unknown> = {}): MockCtx {
    return {
      params,
      request: { validateUsing: sandbox.stub().resolves(body) },
      response: {
        json: sandbox.stub(),
        created: sandbox.stub(),
        badRequest: sandbox.stub(),
        conflict: sandbox.stub(),
      },
    }
  }

  test('index lists prices filtered by plugin with display names', async ({ assert }) => {
    const ctx = createCtx({ pluginId: 'shop' })
    ;(queryBuilder.orderBy as sinon.SinonStub)
      .onSecondCall()
      .resolves([createPriceRecord()] as never)

    await new AdminPurchasablePricesController().index(ctx as never)

    assert.isTrue(queryBuilder.where.calledWith('pluginId', 'shop'))
    const body = ctx.response.json.firstCall.args[0]
    assert.deepEqual(body.data, [
      {
        id: 8,
        pluginId: 'shop',
        sku: 'credits-500',
        displayName: '500 credits',
        provider: 'stripe',
        providerPriceId: 'price_500',
        currency: 'usd',
        unitAmount: 1999,
        isActive: true,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: null,
      },
    ])
  })

  test('store creates a price for a declared SKU with a lowercase currency', async ({ assert }) => {
    const ctx = createCtx(CREATE_BODY)
    const createStub = sandbox
      .stub(PluginPurchasablePrice, 'create')
      .resolves(createPriceRecord() as never)

    await new AdminPurchasablePricesController().store(ctx as never)

    assert.deepEqual(createStub.firstCall.args[0], {
      pluginId: 'shop',
      sku: 'credits-500',
      provider: 'stripe',
      providerPriceId: 'price_500',
      currency: 'usd',
      unitAmount: 1999,
      isActive: true,
    })
    assert.equal(ctx.response.created.firstCall.args[0].data.sku, 'credits-500')
  })

  test('store rejects SKUs the plugin does not declare', async ({ assert }) => {
    const createStub = sandbox.stub(PluginPurchasablePrice, 'create')

    for (const body of [
      { ...CREATE_BODY, sku: 'credits-999' },
      { ...CREATE_BODY, pluginId: 'unknown-plugin' },
    ]) {
      const ctx = createCtx(body)
      await new AdminPurchasablePricesController().store(ctx as never)
      assert.equal(ctx.response.badRequest.firstCall.args[0].error, 'UnknownPurchasable')
    }
    assert.isTrue(createStub.notCalled)
  })

  test('store returns 409 when the SKU or provider price is already mapped', async ({ assert }) => {
    conflictRow = createPriceRecord()
    const ctx = createCtx(CREATE_BODY)
    const createStub = sandbox.stub(PluginPurchasablePrice, 'create')

    await new AdminPurchasablePricesController().store(ctx as never)

    assert.equal(ctx.response.conflict.firstCall.args[0].error, 'ConflictError')
    assert.isTrue(createStub.notCalled)
  })

  test('update merges allowed fields and saves', async ({ assert }) => {
    const record = createPriceRecord()
    sandbox.stub(PluginPurchasablePrice, 'findOrFail').resolves(record as never)
    const ctx = createCtx({ unitAmount: 2499, isActive: false }, { id: 8 })

    await new AdminPurchasablePricesController().update(ctx as never)

    assert.equal(record.unitAmount, 2499)
    assert.isFalse(record.isActive)
    assert.equal(record.providerPriceId, 'price_500')
    assert.isTrue(record.save.calledOnce)
    assert.isTrue(queryBuilder.first.notCalled, 'no conflict lookup without providerPriceId')
    assert.equal(
      ctx.response.json.firstCall.args[0].message,
      'Purchasable price updated successfully'
    )
  })

  test('update returns 409 when the new provider price ID is taken', async ({ assert }) => {
    const record = createPriceRecord()
    sandbox.stub(PluginPurchasablePrice, 'findOrFail').resolves(record as never)
    conflictRow = createPriceRecord({ id: 9 })
    const ctx = createCtx({ providerPriceId: 'price_taken' }, { id: 8 })

    await new AdminPurchasablePricesController().update(ctx as never)

    assert.isTrue(queryBuilder.whereNot.calledWith('id', 8))
    assert.equal(ctx.response.conflict.firstCall.args[0].error, 'ConflictError')
    assert.isTrue(record.save.notCalled)
  })

  test('destroy deletes the price', async ({ assert }) => {
    const record = createPriceRecord()
    sandbox.stub(PluginPurchasablePrice, 'findOrFail').resolves(record as never)
    const ctx = createCtx({}, { id: 8 })

    await new AdminPurchasablePricesController().destroy(ctx as never)

    assert.isTrue(record.delete.calledOnce)
    assert.equal(
      ctx.response.json.firstCall.args[0].message,
      'Purchasable price deleted successfully'
    )
  })
})
