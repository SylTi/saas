import { test } from '@japa/runner'
import sinon from 'sinon'
import SubscriptionTier from '#models/subscription_tier'

test.group('SubscriptionTier.getDefaultTier', (group) => {
  group.each.teardown(() => sinon.restore())

  test('is the active free tier', async ({ assert }) => {
    const free = Object.assign(new SubscriptionTier(), { id: 3, slug: 'free', isActive: true })
    sinon.stub(SubscriptionTier, 'findBySlug').resolves(free)

    assert.strictEqual(await SubscriptionTier.getDefaultTier(), free)
  })

  test('gives the lowest access when the free tier is {0}')
    .with([
      ['deactivated', { id: 3, slug: 'free', isActive: false, level: 5, maxTeamMembers: null }],
      ['deleted', null],
    ] as Array<[string, Partial<SubscriptionTier> | null]>)
    .run(async ({ assert }, [, values]) => {
      const free = values && Object.assign(new SubscriptionTier(), values)
      sinon.stub(SubscriptionTier, 'findBySlug').resolves(free)

      const tier = await SubscriptionTier.getDefaultTier()

      assert.containSubset(tier.$attributes, { level: 0, maxTeamMembers: 1, isActive: false })
      // Recognized as not paying, and never saved
      assert.isTrue(tier.isFreeTier())
      assert.isFalse(tier.$isPersisted)
    })
})
