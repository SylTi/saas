import { describe, it, expect, vi, beforeEach } from 'vitest'
import type {
  PluginBillingService,
  PluginPurchaseDTO,
  PluginPurchaseRefundDTO,
} from '@saas/plugins-core'
import {
  NOTES_CREDIT_PACKS,
  adjustCreditBalance,
  getCreditBalance,
  grantPurchasedCredits,
  revokeRefundedCredits,
  type CreditsDbClient,
} from '../src/credits.js'
import { register } from '../src/server.js'

type FakeDb = CreditsDbClient & { rawQuery: ReturnType<typeof vi.fn> }

function fakeDb(rows: unknown[] = [{ balance: 0 }]): FakeDb {
  return { rawQuery: vi.fn().mockResolvedValue({ rows }) } as FakeDb
}

const PURCHASE: PluginPurchaseDTO = {
  id: 1,
  tenantId: 9,
  pluginId: 'notes',
  sku: 'notes-credits-100',
  provider: 'stripe',
  providerPaymentId: 'cs_1',
  amount: 500,
  currency: 'usd',
  purchasedByUserId: 3,
  completedAt: '2026-12-02T10:00:00.000Z',
  refundedAmount: 0,
}

function refundOf(amount: number, refundedAmount: number): PluginPurchaseRefundDTO {
  return {
    id: 4,
    purchase: { ...PURCHASE, refundedAmount },
    providerRefundId: `ch_1:refunded:${refundedAmount}`,
    amount,
    fullyRefunded: refundedAmount >= 500,
    refundedAt: '2026-12-03T10:00:00.000Z',
  }
}

describe('notes credit pack handlers', () => {
  it('sells the pack declared in plugin.meta.json', async () => {
    const manifest = (await import('../plugin.meta.json')).default as {
      purchasables: Array<{ sku: string }>
    }
    expect(manifest.purchasables.map((p) => p.sku)).toEqual(Object.keys(NOTES_CREDIT_PACKS))
    expect(NOTES_CREDIT_PACKS['notes-credits-100']).toBe(100)
  })

  it('credits the purchased pack to the purchase tenant', async () => {
    const db = fakeDb([{ balance: 100 }])

    await grantPurchasedCredits(PURCHASE, { tenantDb: db })

    expect(db.rawQuery).toHaveBeenCalledOnce()
    expect(db.rawQuery.mock.calls[0][0]).toMatch(/INSERT INTO plugin_notes_credit_balances/)
    expect(db.rawQuery.mock.calls[0][1]).toEqual([9, 100, 100])
  })

  it('rejects an unknown SKU so the webhook is retried', async () => {
    await expect(
      grantPurchasedCredits({ ...PURCHASE, sku: 'other' }, { tenantDb: fakeDb() })
    ).rejects.toThrow('[notes] Unknown credit pack "other"')
  })

  it('debits the refunded share of the pack', async () => {
    const db = fakeDb([{ balance: 75 }])

    await revokeRefundedCredits(refundOf(125, 125), { tenantDb: db })

    expect(db.rawQuery.mock.calls[0][1]).toEqual([9, -25, -25])
  })

  it('debits the remainder on the final refund', async () => {
    const db = fakeDb([{ balance: 0 }])

    await revokeRefundedCredits(refundOf(375, 500), { tenantDb: db })

    expect(db.rawQuery.mock.calls[0][1]).toEqual([9, -75, -75])
  })

  it('leaves the balance alone when a refund rounds to zero credits', async () => {
    const db = fakeDb()

    await revokeRefundedCredits(refundOf(1, 1), { tenantDb: db })

    expect(db.rawQuery).not.toHaveBeenCalled()
  })

  it('clamps the balance at zero and returns the new balance', async () => {
    const db = fakeDb([{ balance: 0 }])

    await expect(adjustCreditBalance(db, 9, -40)).resolves.toBe(0)
    expect(db.rawQuery.mock.calls[0][0]).toMatch(/GREATEST\(plugin_notes_credit_balances\.balance/)
  })

  it('reads a missing balance as zero', async () => {
    await expect(getCreditBalance(fakeDb([]), 9)).resolves.toBe(0)
    await expect(getCreditBalance(fakeDb([{ balance: 42 }]), 9)).resolves.toBe(42)
  })
})

type RouteHandler = (ctx: Record<string, unknown>) => Promise<void> | void
type BillingMock = { [K in keyof PluginBillingService]: ReturnType<typeof vi.fn> }

const OFFERS = [
  {
    sku: 'notes-credits-100',
    displayName: '100 note credits',
    description: null,
    currency: 'usd',
    unitAmount: 500,
  },
]

function fakeResponse(): Record<string, ReturnType<typeof vi.fn>> {
  return {
    json: vi.fn(),
    created: vi.fn(),
    noContent: vi.fn(),
    notFound: vi.fn(),
    forbidden: vi.fn(),
    unprocessableEntity: vi.fn(),
  }
}

describe('notes plugin registration (credit pack)', () => {
  let routes: Map<string, RouteHandler>
  let billing: BillingMock

  beforeEach(async () => {
    routes = new Map()
    const record =
      (method: string) =>
      async (path: string, handler: RouteHandler): Promise<void> => {
        routes.set(`${method} ${path}`, handler)
      }
    billing = {
      getSubscription: vi.fn(),
      listPurchasables: vi.fn().mockResolvedValue(OFFERS),
      createPurchaseCheckout: vi
        .fn()
        .mockResolvedValue({ sessionId: 'cs_1', url: 'https://pay.test' }),
      onPurchaseCompleted: vi.fn().mockReturnValue(() => {}),
      onPurchaseRefunded: vi.fn().mockReturnValue(() => {}),
    }
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await register({
      routes: {
        get: record('GET'),
        post: record('POST'),
        put: record('PUT'),
        delete: record('DELETE'),
      },
      pluginId: 'notes',
      manifest: {},
      billing: billing as unknown as PluginBillingService,
      hooks: { registerAction: vi.fn(), registerFilter: vi.fn() },
    })
  })

  function ctxFor(body: Record<string, unknown>, role = 'owner'): Record<string, unknown> {
    return {
      request: { body: () => body, param: () => undefined },
      response: fakeResponse(),
      auth: { user: { id: 3 } },
      tenant: { id: 9, membership: { role } },
      tenantDb: fakeDb([{ balance: 40 }]),
    }
  }

  function route(key: string): RouteHandler {
    const handler = routes.get(key)
    if (!handler) throw new Error(`Route ${key} not registered`)
    return handler
  }

  it('registers the fulfilment and refund handlers', () => {
    expect(billing.onPurchaseCompleted).toHaveBeenCalledWith(grantPurchasedCredits)
    expect(billing.onPurchaseRefunded).toHaveBeenCalledWith(revokeRefundedCredits)
  })

  it('GET /credits returns the balance and the packs on sale', async () => {
    const ctx = ctxFor({}, 'viewer')

    await route('GET /credits')(ctx)

    expect(billing.listPurchasables).toHaveBeenCalledWith(ctx)
    const response = ctx.response as ReturnType<typeof fakeResponse>
    expect(response.json).toHaveBeenCalledWith({ data: { balance: 40, packs: OFFERS } })
  })

  it('POST /credits/checkout starts a host checkout for the pack', async () => {
    const body = {
      sku: 'notes-credits-100',
      successUrl: 'http://localhost:3000/apps/notes?paid=1',
      cancelUrl: 'http://localhost:3000/apps/notes',
    }
    const ctx = ctxFor(body)

    await route('POST /credits/checkout')(ctx)

    expect(billing.createPurchaseCheckout).toHaveBeenCalledWith(ctx, body)
    const response = ctx.response as ReturnType<typeof fakeResponse>
    expect(response.created).toHaveBeenCalledWith({
      data: { sessionId: 'cs_1', url: 'https://pay.test' },
    })
  })

  it('POST /credits/checkout rejects missing fields', async () => {
    const ctx = ctxFor({ sku: 'notes-credits-100' })

    await route('POST /credits/checkout')(ctx)

    const response = ctx.response as ReturnType<typeof fakeResponse>
    const payload = response.unprocessableEntity.mock.calls[0][0] as {
      error: string
      errors: Array<{ field: string }>
    }
    expect(payload.error).toBe('ValidationError')
    expect(payload.errors.map((error) => error.field)).toEqual(['successUrl', 'cancelUrl'])
    expect(billing.createPurchaseCheckout).not.toHaveBeenCalled()
  })
})
