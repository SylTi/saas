import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import BillingPage from '@/app/billing/page'

const { auth, createPortal, getSubscription, t } = vi.hoisted(() => ({
  auth: { user: { id: 1, currentTenantId: 7 }, isLoading: false },
  createPortal: vi.fn(),
  getSubscription: vi.fn(),
  t: (key: string) => key,
}))

vi.mock('@/contexts/auth-context', () => ({ useAuth: () => auth }))
vi.mock('@/contexts/i18n-context', () => ({ useI18n: () => ({ t }) }))
vi.mock('@/lib/api', () => ({
  billingApi: {
    createPortal,
    getSubscription,
    getTiers: async () => [],
    getBalance: async () => ({ balance: 0, currency: 'usd' }),
  },
}))

describe('billing portal', () => {
  beforeEach(() => {
    auth.user = { id: 1, currentTenantId: 7 }
    createPortal.mockReset()
    getSubscription.mockReset().mockResolvedValue({ subscription: null, canManage: true, hasPaymentMethod: true })
  })

  it('offers payment history without an active subscription and allows retry after a refresh', async () => {
    const portal = Promise.withResolvers<{ url: string }>()
    createPortal.mockReturnValueOnce(portal.promise).mockRejectedValueOnce(new Error('Retry failed'))
    const { rerender } = render(<BillingPage />)

    expect(await screen.findByText('billing.portalHistoryDescription')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'billing.openPortal' }))
    auth.user = { ...auth.user }
    rerender(<BillingPage />)
    await waitFor(() => expect(getSubscription).toHaveBeenCalledTimes(2))
    await act(async () => portal.reject(new Error('Portal temporarily unavailable')))

    expect(await screen.findByText('Portal temporarily unavailable')).toBeInTheDocument()
    expect(createPortal).toHaveBeenCalledWith({ tenantId: 7, returnUrl: window.location.href })
    fireEvent.click(screen.getByRole('button', { name: 'billing.openPortal' }))
    expect(await screen.findByText('Retry failed')).toBeInTheDocument()
    expect(createPortal).toHaveBeenCalledTimes(2)
  })

  it.each(['refresh', 'switch back', 'leave'])('handles a pending portal across %s', async (step) => {
    const portal = Promise.withResolvers<{ url: string }>()
    createPortal.mockReturnValue(portal.promise)
    const navigate = vi.spyOn(window.location, 'assign').mockImplementation(() => {})
    try {
      const { rerender, unmount } = render(<BillingPage />)
      fireEvent.click(await screen.findByRole('button', { name: 'billing.openPortal' }))
      if (step === 'leave') unmount()
      else {
        if (step === 'switch back') {
          auth.user = { id: 1, currentTenantId: 8 }
          rerender(<BillingPage />)
          await waitFor(() => expect(getSubscription).toHaveBeenCalledWith(8))
        }
        auth.user = { id: 1, currentTenantId: 7 }
        rerender(<BillingPage />)
        await waitFor(() => expect(getSubscription).toHaveBeenCalledTimes(step === 'refresh' ? 2 : 3))
        if (step === 'refresh') expect.soft(screen.queryByRole('button', { name: 'common.loading' })).toBeDisabled()
      }
      await act(async () => portal.resolve({ url: 'https://example.com/portal' }))
      if (step === 'refresh') {
        expect(navigate).toHaveBeenCalledTimes(1)
        expect(navigate).toHaveBeenCalledWith('https://example.com/portal')
      } else expect(navigate).not.toHaveBeenCalled()
    } finally {
      navigate.mockRestore()
    }
  })

  it.each([
    { canManage: false, hasPaymentMethod: true },
    { canManage: true, hasPaymentMethod: false },
  ])('does not offer portal access when a permission or customer is missing', async (access) => {
    getSubscription.mockResolvedValue({ subscription: null, ...access })
    render(<BillingPage />)
    expect(await screen.findByText('billing.noActiveSubscription')).toBeInTheDocument()

    expect(screen.queryByRole('button', { name: 'billing.openPortal' })).not.toBeInTheDocument()
    expect(screen.queryByText('billing.portalHistoryDescription')).not.toBeInTheDocument()
    expect(createPortal).not.toHaveBeenCalled()
  })
})
