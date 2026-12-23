import { test } from '@japa/runner'
import {
  buildDiscountMetadata,
  readDiscountRedemption,
} from '#services/providers/checkout_discount'
import { retryOnActiveSubscriptionConflict } from '#utils/active_subscription_conflict'

test.group('Checkout discount metadata', () => {
  test('is read back from the webhook', ({ assert }) => {
    assert.deepEqual(readDiscountRedemption(buildDiscountMetadata(11, 5), 'cs_1'), {
      discountCodeId: 11,
      userId: 5,
      checkoutSessionId: 'cs_1',
    })
  })

  test('is absent from a checkout without a usable discount', ({ assert }) => {
    for (const metadata of [null, undefined, {}, { discount_code_id: 'x' }]) {
      assert.isNull(readDiscountRedemption(metadata, 'cs_1'))
    }
  })
})

test.group('Active subscription conflict', () => {
  const conflict = { code: '23505', constraint: 'subscriptions_one_active_per_tenant' }

  test('runs the transaction once more', async ({ assert }) => {
    let runs = 0
    const result = await retryOnActiveSubscriptionConflict(async () => {
      runs += 1
      if (runs === 1) throw conflict
      return 'done'
    })
    assert.equal(result, 'done')
    assert.equal(runs, 2)
  })

  test('does not repeat other failures', async ({ assert }) => {
    let runs = 0
    const other = Object.assign(new Error('duplicate slug'), { ...conflict, constraint: 'slug' })
    await assert.rejects(
      () =>
        retryOnActiveSubscriptionConflict(async () => {
          runs += 1
          throw other
        }),
      'duplicate slug'
    )
    assert.equal(runs, 1)
  })
})
