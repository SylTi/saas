import { describe, it, expect } from 'vitest'
import { computeRefundClawback } from '../src/billing/refund_clawback.js'
import type { PluginPurchaseRefundDTO } from '../src/types/server.js'

type RefundInput = Pick<PluginPurchaseRefundDTO, 'amount' | 'fullyRefunded' | 'purchase'>

function refund(input: {
  purchaseAmount: number | null
  refundedAmount: number
  amount: number
  fullyRefunded?: boolean
}): RefundInput {
  return {
    amount: input.amount,
    fullyRefunded:
      input.fullyRefunded ??
      (input.purchaseAmount === null || input.refundedAmount >= input.purchaseAmount),
    purchase: {
      id: 1,
      tenantId: 1,
      pluginId: 'shop',
      sku: 'credits-100',
      provider: 'stripe',
      providerPaymentId: 'cs_1',
      amount: input.purchaseAmount,
      currency: 'usd',
      purchasedByUserId: null,
      completedAt: '2026-12-01T00:00:00.000Z',
      refundedAmount: input.refundedAmount,
    },
  }
}

describe('computeRefundClawback', () => {
  it('takes back everything on a full refund', () => {
    expect(
      computeRefundClawback(
        100,
        refund({ purchaseAmount: 1000, refundedAmount: 1000, amount: 1000 })
      )
    ).toBe(100)
  })

  it('takes back a proportional share on a partial refund', () => {
    expect(
      computeRefundClawback(100, refund({ purchaseAmount: 1000, refundedAmount: 250, amount: 250 }))
    ).toBe(25)
  })

  it('adds up to the granted units across successive partial refunds', () => {
    const steps = [
      refund({ purchaseAmount: 999, refundedAmount: 333, amount: 333 }),
      refund({ purchaseAmount: 999, refundedAmount: 666, amount: 333 }),
      refund({ purchaseAmount: 999, refundedAmount: 999, amount: 333 }),
    ]

    const taken = steps.map((step) => computeRefundClawback(10, step))

    expect(taken.reduce((sum, units) => sum + units, 0)).toBe(10)
    expect(taken).toEqual([3, 4, 3])
  })

  it('takes back the remainder when a partial refund is followed by a full one', () => {
    const first = computeRefundClawback(
      100,
      refund({ purchaseAmount: 1000, refundedAmount: 400, amount: 400 })
    )
    const rest = computeRefundClawback(
      100,
      refund({ purchaseAmount: 1000, refundedAmount: 1000, amount: 600 })
    )

    expect(first + rest).toBe(100)
  })

  it('takes back everything once when the purchase amount is unknown', () => {
    expect(
      computeRefundClawback(50, refund({ purchaseAmount: null, refundedAmount: 500, amount: 500 }))
    ).toBe(50)
    expect(
      computeRefundClawback(
        50,
        refund({ purchaseAmount: null, refundedAmount: 800, amount: 300, fullyRefunded: false })
      )
    ).toBe(0)
  })

  it('never takes back more than was granted when refunds exceed the amount', () => {
    expect(
      computeRefundClawback(
        100,
        refund({ purchaseAmount: 1000, refundedAmount: 1500, amount: 1500 })
      )
    ).toBe(100)
  })

  it('rejects invalid granted units', () => {
    const input = refund({ purchaseAmount: 1000, refundedAmount: 100, amount: 100 })
    expect(() => computeRefundClawback(-1, input)).toThrow(RangeError)
    expect(() => computeRefundClawback(1.5, input)).toThrow(RangeError)
  })
})
