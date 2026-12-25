import { test } from '@japa/runner'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import AdminController from '#controllers/admin_controller'
import Price from '#models/price'
import Product from '#models/product'
import SubscriptionTier from '#models/subscription_tier'
import { systemOps } from '#services/system_operation_service'
import {
  createPriceValidator,
  createProductValidator,
  listPricesValidator,
  updatePriceValidator,
  updateProductValidator,
} from '#validators/admin'

const PRODUCT_CONFLICT = {
  error: 'ConflictError',
  message: 'A product already exists for this provider product ID, or for this tier and provider',
}
const PRICE_CONFLICT = {
  error: 'ConflictError',
  message: 'A price with this provider price ID already exists',
}

test.group('AdminController duplicate provider ids', (group) => {
  const controller = new AdminController()
  const trx = { name: 'savepoint' }

  group.each.setup(() => {
    sinon.stub(systemOps, 'withSystemContext').callsFake((callback) => callback(trx as never))
    sinon.stub(SubscriptionTier, 'find').resolves(new SubscriptionTier())
    sinon.stub(Product, 'find').resolves(new Product())
    sinon.stub(Product, 'findByTierAndProvider').resolves(null)
  })
  group.each.teardown(() => sinon.restore())

  /** Make creating and saving both kinds of rows fail */
  function stubWrites(error: Error): void {
    const product = Object.assign(new Product(), { id: 1 })
    const price = Object.assign(new Price(), { id: 1 })
    sinon.stub(Product, 'create').rejects(error)
    sinon.stub(Price, 'create').rejects(error)
    sinon.stub(Product, 'findOrFail').resolves(product)
    sinon.stub(Price, 'findOrFail').resolves(price)
    for (const row of [product, price]) {
      sinon.stub(row, 'useTransaction').returnsThis()
      sinon.stub(row, 'save').rejects(error)
    }
  }

  function createContext(): { ctx: never; conflict: sinon.SinonStub } {
    const conflict = sinon.stub()
    const body = { currency: 'usd', providerProductId: 'prod_1', providerPriceId: 'price_1' }
    const ctx = {
      params: { id: 1 },
      request: { validateUsing: sinon.stub().resolves(body) },
      response: { conflict },
    }
    return { ctx: ctx as never, conflict }
  }

  const WRITES = [
    { handler: 'createProduct', expected: PRODUCT_CONFLICT },
    { handler: 'updateProduct', expected: PRODUCT_CONFLICT },
    { handler: 'createPrice', expected: PRICE_CONFLICT },
    { handler: 'updatePrice', expected: PRICE_CONFLICT },
  ] as const

  test('{handler} answers 409 for an id that is already linked')
    .with([...WRITES])
    .run(async ({ assert }, { handler, expected }) => {
      stubWrites(Object.assign(new Error('duplicate key'), { code: '23505' }))
      const { ctx, conflict } = createContext()

      await controller[handler](ctx)

      assert.deepEqual(conflict.args, [[expected]])
    })

  test('{handler} does not hide another error')
    .with([...WRITES])
    .run(async ({ assert }, { handler }) => {
      stubWrites(new Error('connection lost'))
      const { ctx, conflict } = createContext()

      await assert.rejects(() => controller[handler](ctx), 'connection lost')
      assert.isFalse(conflict.called)
    })
})

test.group('Admin billing validators', () => {
  test('ids that the database cannot hold are refused: {$self}')
    .with([2147483648, 1.5])
    .run(async ({ assert }, id) => {
      const product = { provider: 'stripe', providerProductId: 'prod_1' }
      const price = {
        provider: 'stripe',
        providerPriceId: 'price_1',
        interval: 'month',
        currency: 'usd',
        unitAmount: 100,
      }

      await assert.rejects(() => createProductValidator.validate({ ...product, tierId: id }))
      await assert.rejects(() => createPriceValidator.validate({ ...price, productId: id }))
      await assert.rejects(() => listPricesValidator.validate({ productId: id }))
      assert.containSubset(await createProductValidator.validate({ ...product, tierId: 2 }), {
        tierId: 2,
      })
    })

  test('unknown providers and ids longer than their columns are refused', async ({ assert }) => {
    const product = { tierId: 2, provider: 'lemonsqueezy', providerProductId: 'i'.repeat(255) }
    const price = {
      productId: 1,
      provider: product.provider,
      providerPriceId: product.providerProductId,
      interval: 'month',
      currency: 'usd',
      unitAmount: 100,
    }
    const unknownName = { provider: 'other' }
    const longProductId = { providerProductId: 'i'.repeat(256) }
    const longPriceId = { providerPriceId: 'i'.repeat(256) }

    assert.containSubset(await createProductValidator.validate(product), product)
    assert.containSubset(await createPriceValidator.validate(price), price)
    await assert.rejects(() => createProductValidator.validate({ ...product, ...unknownName }))
    await assert.rejects(() => createProductValidator.validate({ ...product, ...longProductId }))
    await assert.rejects(() => updateProductValidator.validate(longProductId))
    await assert.rejects(() => createPriceValidator.validate({ ...price, ...unknownName }))
    await assert.rejects(() => createPriceValidator.validate({ ...price, ...longPriceId }))
    await assert.rejects(() => updatePriceValidator.validate(longPriceId))
  })
})

test.group('AdminController product and price responses', (group) => {
  const PRICE = {
    id: 5,
    productId: 3,
    tierSlug: 'pro',
    tierName: 'Pro',
    provider: 'stripe',
    providerPriceId: 'price_1',
    interval: 'month',
    currency: 'usd',
    unitAmount: 100,
    taxBehavior: 'exclusive',
    isActive: true,
  }
  const PRODUCT = {
    id: 3,
    tierId: 2,
    tierSlug: 'pro',
    tierName: 'Pro',
    provider: 'stripe',
    providerProductId: 'prod_1',
  }
  const createdAt = DateTime.utc(2026, 1, 5)
  const DATES = { createdAt: createdAt.toISO(), updatedAt: null }

  group.each.setup(() => {
    sinon.stub(systemOps, 'withSystemContext').callsFake((callback) => callback({} as never))
  })
  group.each.teardown(() => sinon.restore())

  /** Rows as loaded with their relations, and a query that returns them */
  function stubRows(): void {
    const { tierSlug, tierName, ...productColumns } = PRODUCT
    const { tierSlug: slug, tierName: name, ...priceColumns } = PRICE
    const dates = { createdAt, updatedAt: null }
    const tier = { slug, name }
    const product = { ...productColumns, ...dates, tier, prices: [priceColumns] }
    const price = { ...priceColumns, ...dates, product }
    for (const [model, row] of [
      [Product, product],
      [Price, price],
    ] as const) {
      const saved = {
        ...row,
        load: async () => {},
        save: async () => {},
        useTransaction: () => saved,
      }
      const query = {
        preload: () => query,
        orderBy: () => query,
        then: (resolve: (rows: unknown[]) => void) => resolve([row]),
      }
      const queries = model as unknown as Record<'query' | 'findOrFail' | 'create', () => unknown>
      sinon.stub(queries, 'query').returns(query)
      sinon.stub(queries, 'findOrFail').resolves(saved)
      sinon.stub(queries, 'create').resolves(saved)
    }
    sinon.stub(SubscriptionTier, 'find').resolves(new SubscriptionTier())
    sinon.stub(Product, 'find').resolves(new Product())
    sinon.stub(Product, 'findByTierAndProvider').resolves(null)
  }

  test('{handler} describes the row with the documented keys')
    .with([
      {
        handler: 'listProducts',
        data: [
          {
            ...PRODUCT,
            prices: [
              {
                id: 5,
                interval: 'month',
                currency: 'usd',
                unitAmount: 100,
                taxBehavior: 'exclusive',
                isActive: true,
                providerPriceId: 'price_1',
              },
            ],
            ...DATES,
          },
        ],
      },
      { handler: 'createProduct', data: PRODUCT },
      { handler: 'updateProduct', data: PRODUCT },
      { handler: 'listPrices', data: [{ ...PRICE, ...DATES }] },
      { handler: 'createPrice', data: PRICE },
      { handler: 'updatePrice', data: PRICE },
    ] as const)
    .run(async ({ assert }, { handler, data }) => {
      stubRows()
      const answer = sinon.stub()
      const ctx = {
        params: { id: 1 },
        request: { validateUsing: async () => ({ currency: 'usd' }) },
        response: { json: answer, created: answer },
      }

      await new AdminController()[handler](ctx as never)

      // Compared as text, so that the order of the keys counts
      assert.equal(JSON.stringify(answer.firstCall.args[0].data), JSON.stringify(data))
    })
})
