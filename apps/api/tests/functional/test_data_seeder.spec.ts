import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import sinon from 'sinon'
import SubscriptionTier from '#models/subscription_tier'
import TestDataSeeder from '#database/seeders/test_data_seeder'
import { truncateAllTables } from '../bootstrap.js'
import { FREE_TIER_REMOVALS, restoreFreeTier } from './helpers/free_tier.js'
import { adminDb } from './helpers/plugin_purchase_fixtures.js'

test.group('Test data seeder', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
    sinon.stub(console, 'log')
  })
  group.each.teardown(async () => {
    sinon.restore()
    await truncateAllTables()
    await restoreFreeTier()
  })

  test('subscribes nobody to an inactive tier', async ({ assert }) => {
    await FREE_TIER_REMOVALS.deactivated()
    const free = await SubscriptionTier.findBySlugOrFail('free')

    await new TestDataSeeder(db.connection()).run()

    const rows = await adminDb().from('subscriptions').select('tier_id')
    assert.isNotEmpty(rows)
    assert.notInclude(
      rows.map((row) => row.tier_id),
      free.id
    )
  })
})
