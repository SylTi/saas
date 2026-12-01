import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SubscriptionStatus } from '@/components/billing/subscription-status'

const { createPortal } = vi.hoisted(() => ({ createPortal: vi.fn() }))

vi.mock('@/lib/api', () => ({ billingApi: { createPortal } }))

vi.mock('@/contexts/i18n-context', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

describe('billing portal', () => {
  beforeEach(() => {
    createPortal.mockReset()
  })

  it('offers payment history without an active subscription when a billing customer exists', async () => {
    createPortal.mockRejectedValue(new Error('Portal temporarily unavailable'))
    render(<SubscriptionStatus subscription={{ subscription: null, canManage: true, hasPaymentMethod: true }} />)

    expect(screen.getByText('billing.portalHistoryDescription')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'billing.openPortal' }))

    expect(await screen.findByText('Portal temporarily unavailable')).toBeInTheDocument()
    expect(createPortal).toHaveBeenCalledWith(window.location.href)
    expect(screen.getByRole('button', { name: 'billing.openPortal' })).toBeEnabled()
  })

  it.each([
    { canManage: false, hasPaymentMethod: true },
    { canManage: true, hasPaymentMethod: false },
  ])('does not offer portal access when a permission or customer is missing', (access) => {
    render(<SubscriptionStatus subscription={{ subscription: null, ...access }} />)

    expect(screen.queryByRole('button', { name: 'billing.openPortal' })).not.toBeInTheDocument()
    expect(screen.queryByText('billing.portalHistoryDescription')).not.toBeInTheDocument()
    expect(createPortal).not.toHaveBeenCalled()
  })
})
