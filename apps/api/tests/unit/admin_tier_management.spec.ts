import { test } from '@japa/runner'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import AdminTiersController from '#controllers/admin_tiers_controller'
import Product from '#models/product'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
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

  function stubTier(subscriptions: number, products: number): sinon.SinonStub {
    const tier = Object.assign(new SubscriptionTier(), { id: 2 })
    sinon.stub(SubscriptionTier, 'findOrFail').resolves(tier)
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
      ['3 subscriptions', 3, 0],
      ['1 product', 0, 1],
      ['1 subscription and 2 products', 1, 2],
    ] as Array<[string, number, number]>)
    .run(async ({ assert }, [usage, subscriptions, products]) => {
      const remove = stubTier(subscriptions, products)

      const { conflict, json } = await destroy()

      assert.deepEqual(conflict.args, [
        [{ error: 'ConflictError', message: `This tier is still used by ${usage}` }],
      ])
      assert.isFalse(remove.called)
      assert.isFalse(json.called)
    })

  test('an unused tier is deleted in the transaction that checked it', async ({ assert }) => {
    const remove = stubTier(0, 0)

    const { conflict, json } = await destroy()

    assert.isTrue(remove.calledOnce)
    assert.isTrue((SubscriptionTier.findOrFail as sinon.SinonStub).calledWith(2, { client: trx }))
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
    sinon.stub(SubscriptionTier, 'findOrFail').resolves(tier)
    sinon.stub(SubscriptionTier, 'query').returns({ orderBy: async () => [tier] } as never)
    const response = { json: sinon.stub(), created: sinon.stub() }
    const request = { validateUsing: async () => ({ slug: 'pro', name: 'Pro' }) }
    const ctx = { params: { id: 2 }, request, response } as never
    const controller = new AdminTiersController()

    await controller.index(ctx)
    await controller.update(ctx)
    await controller.store(ctx)

    // Compared as text, so that the order of the keys counts
    const listed = { ...fields, createdAt: createdAt.toISO(), updatedAt: null }
    assert.equal(JSON.stringify(response.json.args[0][0].data), JSON.stringify([listed]))
    assert.equal(JSON.stringify(response.json.args[1][0].data), JSON.stringify(fields))
    assert.equal(JSON.stringify(response.created.args[0][0].data), JSON.stringify(fields))
  })
})
