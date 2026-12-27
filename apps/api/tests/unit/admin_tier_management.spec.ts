import { test } from '@japa/runner'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import AdminTiersController from '#controllers/admin_tiers_controller'
import Product from '#models/product'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import SubscriptionTierPlugin from '#models/subscription_tier_plugin'
import { systemOps } from '#services/system_operation_service'
import { createTierValidator, updateTierValidator } from '#validators/admin'

test.group('AdminTiersController destroy', (group) => {
  const trx = {}

  group.each.setup(() => {
    sinon.stub(systemOps, 'withSystemContext').callsFake((callback) => callback(trx as never))
  })
  group.each.teardown(() => sinon.restore())

  function stubCount(model: { query: unknown }, total: number): sinon.SinonStub {
    // PostgreSQL returns counts as strings
    const query = { where: () => query, count: async () => [{ $extras: { total: `${total}` } }] }
    return sinon.stub(model as { query: () => unknown }, 'query').returns(query)
  }

  function stubTier(
    subscriptions: number,
    products: number,
    values: Partial<SubscriptionTier> = {}
  ): sinon.SinonStub {
    const tier = Object.assign(new SubscriptionTier(), { id: 2, ...values })
    sinon.stub(SubscriptionTier, 'findForUpdateOrFail').resolves(tier)
    stubCount(Subscription, subscriptions)
    stubCount(Product, products)
    return sinon.stub(tier, 'delete').resolves()
  }

  async function destroy(): Promise<Record<'json' | 'conflict', sinon.SinonStub>> {
    const response = { json: sinon.stub(), conflict: sinon.stub() }
    await new AdminTiersController().destroy({ params: { id: 2 }, response } as never)
    return response
  }

  test('a tier in use is kept: {0}')
    .with([
      ['3 subscriptions (past ones included)', 3, 0],
      ['1 product', 0, 1],
      ['1 subscription (past ones included) and 2 products', 1, 2],
    ] as Array<[string, number, number]>)
    .run(async ({ assert }, [usage, subscriptions, products]) => {
      const remove = stubTier(subscriptions, products, { isActive: true })

      const { conflict, json } = await destroy()

      const message =
        `This tier cannot be deleted, because it is used by ${usage}. ` +
        'Deactivate it instead, so that nobody can choose it.'
      assert.deepEqual(conflict.args, [[{ error: 'ConflictError', message }]])
      assert.isFalse(remove.called)
      assert.isFalse(json.called)
    })

  test('a free tier in use is refused for that reason, active or not', async ({ assert }) => {
    for (const [isActive, advice] of [
      [true, 'Deactivate it instead'],
      [false, 'It is already inactive'],
    ] as Array<[boolean, string]>) {
      sinon.restore()
      sinon.stub(systemOps, 'withSystemContext').callsFake((callback) => callback(trx as never))
      stubTier(4, 0, { slug: 'free', isActive })

      const { conflict } = await destroy()

      const { message } = conflict.firstCall.args[0]
      assert.include(message, 'used by 4 subscriptions (past ones included)')
      assert.include(message, advice)
    }
  })

  test('the free tier must be deactivated before it is deleted', async ({ assert }) => {
    const active = stubTier(0, 0, { slug: 'free', isActive: true })
    const { conflict } = await destroy()
    assert.include(conflict.firstCall.args[0].message, 'Deactivate the free tier')
    assert.isFalse(active.called)

    sinon.restore()
    sinon.stub(systemOps, 'withSystemContext').callsFake((callback) => callback(trx as never))
    const inactive = stubTier(0, 0, { slug: 'free', isActive: false })
    const { json } = await destroy()
    assert.isTrue(inactive.calledOnce)
    assert.isTrue(json.calledOnce)
  })

  test('an unused tier is deleted in the transaction that checked it', async ({ assert }) => {
    const remove = stubTier(0, 0)

    const { conflict, json } = await destroy()

    assert.isTrue(remove.calledOnce)
    assert.isTrue((SubscriptionTier.findForUpdateOrFail as sinon.SinonStub).calledWith(2, trx))
    assert.isTrue((Subscription.query as sinon.SinonStub).calledWith({ client: trx }))
    assert.isTrue((Product.query as sinon.SinonStub).calledWith({ client: trx }))
    assert.isTrue(json.calledOnceWith({ message: 'Tier deleted successfully' }))
    assert.isFalse(conflict.called)
  })

  test('a reference added meanwhile is a conflict, another error is not', async ({ assert }) => {
    const remove = stubTier(0, 0)
    remove.rejects(Object.assign(new Error('violates foreign key'), { code: '23503' }))

    const { conflict } = await destroy()

    assert.equal(conflict.firstCall.args[0].error, 'ConflictError')
    assert.include(conflict.firstCall.args[0].message, 'Deactivate it instead')

    remove.rejects(new Error('connection lost'))
    await assert.rejects(() => destroy(), 'connection lost')
  })
})

test.group('Tier validators', () => {
  test('a description, which is not stored, is not accepted', async ({ assert }) => {
    const description = 'For small teams'

    const created = await createTierValidator.validate({
      slug: 'pro',
      name: 'Pro',
      level: 1,
      description,
    })
    const updated = await updateTierValidator.validate({ name: 'Pro', description })

    assert.notProperty(created, 'description')
    assert.notProperty(updated, 'description')
  })

  test('a slug or name longer than its column is refused', async ({ assert }) => {
    const tier = { slug: 's'.repeat(20), name: 'n'.repeat(50), level: 1 }

    assert.containSubset(await createTierValidator.validate(tier), tier)
    assert.containSubset(await updateTierValidator.validate({ name: tier.name }), {
      name: tier.name,
    })
    await assert.rejects(() => createTierValidator.validate({ ...tier, slug: `${tier.slug}s` }))
    await assert.rejects(() => createTierValidator.validate({ ...tier, name: `${tier.name}n` }))
    await assert.rejects(() => updateTierValidator.validate({ name: `${tier.name}n` }))
  })
})

test.group('AdminTiersController price and level', (group) => {
  group.each.setup(() => {
    sinon.stub(systemOps, 'withSystemContext').callsFake((callback) => callback({} as never))
    sinon.stub(SubscriptionTier, 'findBySlug').resolves(null)
  })
  group.each.teardown(() => sinon.restore())

  function createContext(body: Record<string, unknown>): {
    ctx: never
    response: Record<'json' | 'created' | 'badRequest', sinon.SinonStub>
  } {
    const response = { json: sinon.stub(), created: sinon.stub(), badRequest: sinon.stub() }
    const request = { validateUsing: async () => body }
    return { ctx: { params: { id: 2 }, request, response } as never, response }
  }

  test('creating at level {0} with price {1}: accepted {2}')
    .with([
      [0, 999, false],
      [0, 0, true],
      [0, undefined, true],
      [1, 999, true],
    ] as Array<[number, number | undefined, boolean]>)
    .run(async ({ assert }, [level, priceMonthly, accepted]) => {
      const create = sinon.stub(SubscriptionTier, 'create').resolves(new SubscriptionTier())
      const { ctx, response } = createContext({ slug: 'pro', name: 'Pro', level, priceMonthly })

      await new AdminTiersController().store(ctx)

      assert.equal(create.called, accepted)
      assert.equal(response.badRequest.called, !accepted)
      if (!accepted) {
        assert.equal(response.badRequest.firstCall.args[0].error, 'ValidationError')
      }
    })

  test('updating checks the resulting tier: {0}')
    .with([
      ['a paid tier moves to level 0', { level: 1, priceMonthly: '999.00' }, { level: 0 }, false],
      [
        'a tier at level 0 gets a price',
        { level: 0, priceMonthly: null },
        { priceMonthly: 5 },
        false,
      ],
      [
        'the price goes with the level',
        { level: 1, priceMonthly: '999.00' },
        { level: 0, priceMonthly: null },
        true,
      ],
      [
        'a tier already priced at level 0 is deactivated',
        { level: 0, priceMonthly: '999.00' },
        { isActive: false },
        true,
      ],
      [
        'a tier already priced at level 0 is saved from the admin form',
        { level: 0, priceMonthly: '999.00' },
        { name: 'Basic', level: 0, priceMonthly: 999 },
        true,
      ],
      [
        'a tier already priced at level 0 gets another price',
        { level: 0, priceMonthly: '999.00' },
        { priceMonthly: 1999 },
        false,
      ],
      ['the free tier is renamed', { level: 0, priceMonthly: '0.00' }, { name: 'Basic' }, true],
    ] as Array<[string, Record<string, unknown>, Record<string, unknown>, boolean]>)
    .run(async ({ assert }, [, stored, changes, accepted]) => {
      const tier = Object.assign(new SubscriptionTier(), { id: 2, ...stored })
      sinon.stub(SubscriptionTier, 'findForUpdateOrFail').resolves(tier)
      const save = sinon.stub(tier, 'save').resolves(tier)
      const { ctx, response } = createContext(changes)

      await new AdminTiersController().update(ctx)

      assert.equal(save.called, accepted)
      assert.equal(response.json.called, accepted)
      assert.equal(response.badRequest.called, !accepted)
    })
})

test.group('AdminTiersController responses', (group) => {
  group.each.teardown(() => sinon.restore())

  test('a tier is described the same in every answer', async ({ assert }) => {
    const fields = {
      id: 2,
      slug: 'pro',
      name: 'Pro',
      description: null,
      level: 1,
      maxTeamMembers: 5,
      priceMonthly: 999,
      yearlyDiscountPercent: 20,
      features: { support: 'email' },
      isActive: true,
    }
    const { description, ...columns } = fields
    const createdAt = DateTime.utc(2026, 1, 5)
    const tier = Object.assign(new SubscriptionTier(), columns, { createdAt, updatedAt: null })
    sinon.stub(tier, 'save').resolves(tier)
    sinon.stub(SubscriptionTier, 'findBySlug').resolves(null)
    sinon.stub(SubscriptionTier, 'create').resolves(tier)
    sinon.stub(SubscriptionTier, 'findForUpdateOrFail').resolves(tier)
    sinon.stub(systemOps, 'withSystemContext').callsFake((callback) => callback({} as never))
    sinon.stub(SubscriptionTier, 'query').returns({ orderBy: async () => [tier] } as never)
    sinon.stub(SubscriptionTierPlugin, 'query').returns({ orderBy: async () => [] } as never)
    const response = { json: sinon.stub(), created: sinon.stub() }
    const request = { validateUsing: async () => ({ slug: 'pro', name: 'Pro' }) }
    const ctx = { params: { id: 2 }, request, response } as never
    const controller = new AdminTiersController()

    await controller.index(ctx)
    await controller.update(ctx)
    await controller.store(ctx)

    // Compared as text, so that the order of the keys counts
    const described = { ...fields, plugins: [], inheritedPlugins: [] }
    const listed = { ...described, createdAt: createdAt.toISO(), updatedAt: null }
    assert.equal(JSON.stringify(response.json.args[0][0].data), JSON.stringify([listed]))
    assert.equal(JSON.stringify(response.json.args[1][0].data), JSON.stringify(described))
    assert.equal(JSON.stringify(response.created.args[0][0].data), JSON.stringify(described))
  })
})
