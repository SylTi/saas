import { test } from '@japa/runner'
import {
  buildPurchaseMetadata,
  InvalidPurchaseMetadataError,
  isPurchaseMetadata,
  parsePurchaseMetadata,
} from '#services/plugin_purchases/purchase_metadata'

test.group('Plugin purchase metadata', () => {
  test('builds string metadata and round-trips through the parser', ({ assert }) => {
    const metadata = buildPurchaseMetadata({
      tenantId: 12,
      purchasablePriceId: 3,
      purchasedByUserId: 7,
    })

    assert.deepEqual(metadata, { tenant_id: '12', purchase_price_id: '3', purchased_by: '7' })
    assert.deepEqual(parsePurchaseMetadata(metadata), {
      tenantId: 12,
      purchasablePriceId: 3,
      purchasedByUserId: 7,
    })
  })

  test('omits purchased_by when there is no buyer user', ({ assert }) => {
    const metadata = buildPurchaseMetadata({
      tenantId: 12,
      purchasablePriceId: 3,
      purchasedByUserId: null,
    })

    assert.notProperty(metadata, 'purchased_by')
    assert.isNull(parsePurchaseMetadata(metadata).purchasedByUserId)
  })

  test('detects the purchase marker only', ({ assert }) => {
    assert.isTrue(isPurchaseMetadata({ tenant_id: '1', purchase_price_id: '2' }))
    assert.isFalse(isPurchaseMetadata({ tenant_id: '1', tier_id: '2' }))
    assert.isFalse(isPurchaseMetadata(null))
    assert.isFalse(isPurchaseMetadata(['purchase_price_id']))
  })

  test('accepts numeric values echoed back by providers', ({ assert }) => {
    assert.deepEqual(parsePurchaseMetadata({ tenant_id: 4, purchase_price_id: 9 }), {
      tenantId: 4,
      purchasablePriceId: 9,
      purchasedByUserId: null,
    })
  })

  test('rejects missing, non-numeric, zero and negative identifiers', ({ assert }) => {
    const invalid: unknown[] = [
      undefined,
      { purchase_price_id: '1' },
      { tenant_id: 'abc', purchase_price_id: '1' },
      { tenant_id: '0', purchase_price_id: '1' },
      { tenant_id: '-3', purchase_price_id: '1' },
      { tenant_id: '1', purchase_price_id: '1.5' },
      { tenant_id: '1', purchase_price_id: '0x10' },
    ]

    for (const metadata of invalid) {
      assert.throws(() => parsePurchaseMetadata(metadata), InvalidPurchaseMetadataError)
    }
  })

  test('ignores an unparseable purchased_by instead of failing the purchase', ({ assert }) => {
    const parsed = parsePurchaseMetadata({
      tenant_id: '1',
      purchase_price_id: '2',
      purchased_by: 'system',
    })

    assert.isNull(parsed.purchasedByUserId)
  })
})
