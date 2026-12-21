import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import BillingPage from '@/app/billing/page'
import type { BillingSubscriptionDTO, UserDTO } from '@saas/shared'

const { auth, billingApi, t } = vi.hoisted(() => ({
  auth: { user: null as Pick<UserDTO, 'id' | 'currentTenantId'> | null, isLoading: false },
  billingApi: { getTiers: vi.fn(), getSubscription: vi.fn(), getBalance: vi.fn(), cancelSubscription: vi.fn() },
  t: (key: string) => key,
}))

vi.mock('@/contexts/auth-context', () => ({ useAuth: () => auth }))
vi.mock('@/contexts/i18n-context', () => ({ useI18n: () => ({ t }) }))
vi.mock('@/lib/api', () => ({ billingApi, ApiError: Error }))

const customer = { subscription: null, canManage: true, hasPaymentMethod: true }

describe('billing page', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    auth.user = { id: 1, currentTenantId: 7 }
    billingApi.getTiers.mockResolvedValue([])
    billingApi.getSubscription.mockResolvedValue(customer)
    billingApi.getBalance.mockResolvedValue({ balance: 1500, currency: 'usd' })
  })

  it('loads the subscription and balance for the displayed tenant', async () => {
    render(<BillingPage />)
    expect(await screen.findByText('$15.00')).toBeInTheDocument()
    expect(billingApi.getSubscription).toHaveBeenCalledWith(7)
    expect(billingApi.getBalance).toHaveBeenCalledWith(7)
  })

  it.each([null, { id: 1, currentTenantId: null }])('loads only public plans without a tenant (%j)', async (user) => {
    auth.user = user
    render(<BillingPage />)
    expect(await screen.findByText('billing.availablePlans')).toBeInTheDocument()
    expect(billingApi.getTiers).toHaveBeenCalled()
    expect(billingApi.getSubscription).not.toHaveBeenCalled()
    expect(billingApi.getBalance).not.toHaveBeenCalled()
  })

  it.each([{ id: 1, currentTenantId: 8 }, { id: 2, currentTenantId: 7 }])(
    'clears the previous customer if loading the new selection fails (%j)',
    async (user) => {
      const { rerender } = render(<BillingPage />)
      expect(await screen.findByText('billing.openPortal')).toBeInTheDocument()
      billingApi.getSubscription.mockRejectedValueOnce(new Error('Cannot read this subscription'))
      auth.user = user
      rerender(<BillingPage />)
      expect(await screen.findByText('Cannot read this subscription')).toBeInTheDocument()
      expect(screen.queryByText('billing.openPortal')).not.toBeInTheDocument()
    }
  )

  it('keeps a confirmed cancellation pending across refresh and reloads after completion', async () => {
    const cancellation = Promise.withResolvers<void>()
    billingApi.cancelSubscription.mockReturnValueOnce(cancellation.promise)
    billingApi.getSubscription.mockResolvedValue({
      ...customer,
      subscription: {
        id: 1, tenantId: 7, status: 'active', providerSubscriptionId: 'sub_7', providerName: 'stripe',
        startsAt: '2025-01-01', expiresAt: null, createdAt: '2025-01-01', updatedAt: null,
        tier: {
          id: 2, slug: 'pro', name: 'Pro', description: null, level: 1, maxTeamMembers: null,
          priceMonthly: 1999, yearlyDiscountPercent: null, features: null, isActive: true,
        },
      },
    } satisfies BillingSubscriptionDTO)
    const { rerender } = render(<BillingPage />)
    fireEvent.click(await screen.findByText('billing.cancelSubscription'))
    expect(billingApi.cancelSubscription).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByText('billing.confirmCancel'))
    auth.user = { id: 1, currentTenantId: 7 }
    rerender(<BillingPage />)
    await waitFor(() => expect(billingApi.getSubscription).toHaveBeenCalledTimes(2))
    expect.soft(screen.queryByRole('button', { name: 'billing.cancelling' })).toBeDisabled()
    billingApi.getSubscription.mockResolvedValue(customer)
    await act(async () => cancellation.resolve())
    expect(await screen.findByText('billing.noActiveSubscription')).toBeInTheDocument()
    expect(billingApi.cancelSubscription).toHaveBeenCalledWith(7)
    expect(billingApi.getSubscription.mock.calls).toEqual([[7], [7], [7]])
  })

  it('rechecks billing access when the same account refreshes its membership', async () => {
    const { rerender } = render(<BillingPage />)
    expect(await screen.findByText('billing.openPortal')).toBeInTheDocument()
    billingApi.getSubscription.mockResolvedValueOnce({ ...customer, canManage: false })
    auth.user = { id: 1, currentTenantId: 7 }
    rerender(<BillingPage />)
    await waitFor(() => expect(billingApi.getSubscription).toHaveBeenCalledTimes(2))
    expect(screen.queryByText('billing.openPortal')).not.toBeInTheDocument()
  })

  it('ignores a previous tenant’s subscription when it arrives after switching', async () => {
    const previous = Promise.withResolvers<BillingSubscriptionDTO>()
    billingApi.getSubscription.mockReturnValueOnce(previous.promise)
      .mockResolvedValueOnce({ ...customer, canManage: false })
    const { rerender } = render(<BillingPage />)
    await waitFor(() => expect(billingApi.getSubscription).toHaveBeenCalledWith(7))
    auth.user = { id: 1, currentTenantId: 8 }
    rerender(<BillingPage />)
    expect(await screen.findByText('billing.noActiveSubscription')).toBeInTheDocument()
    await act(async () => previous.resolve(customer))
    expect(screen.queryByText('billing.openPortal')).not.toBeInTheDocument()
  })
})
