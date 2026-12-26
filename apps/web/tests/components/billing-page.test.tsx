import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import BillingPage from '@/app/billing/page'
import type { BillingSubscriptionDTO, BillingTierDTO, UserDTO } from '@saas/shared'

const { auth, billingApi, t, toast } = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn() },
  auth: { user: null as Pick<UserDTO, 'id' | 'currentTenantId'> | null, isLoading: false },
  billingApi: { getTiers: vi.fn(), getSubscription: vi.fn(), getBalance: vi.fn(), cancelSubscription: vi.fn(), createPortal: vi.fn(), validateDiscountCode: vi.fn(), createCheckout: vi.fn(), redeemCoupon: vi.fn() },
  t: (key: string) => key,
}))

vi.mock('@/contexts/auth-context', () => ({ useAuth: () => auth }))
vi.mock('@/contexts/i18n-context', () => ({ useI18n: () => ({ t }) }))
vi.mock('@/lib/api', () => ({ billingApi, ApiError: Error }))
vi.mock('sonner', () => ({ toast }))

const customer = { subscription: null, canManage: true, hasPaymentMethod: true, trialAvailable: true }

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
        startsAt: '2025-01-01', expiresAt: null, willRenew: true, willPause: false, createdAt: '2025-01-01', updatedAt: null,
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
    expect(toast.success).toHaveBeenCalledWith('billing.cancellationConfirmed')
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

  function plan(currency: string, yearlyDiscountPercent: number | null = null, trialDays: number | null = null): BillingTierDTO {
    const price = {
      productId: 1, provider: 'stripe', currency, unitAmount: 1999, taxBehavior: 'inclusive', isActive: true, trialDays,
    }
    return {
      tier: {
        id: 2, slug: 'pro', name: 'Pro', description: null, level: 1, maxTeamMembers: null,
        priceMonthly: 1999, yearlyDiscountPercent, features: null, isActive: true,
      },
      prices: [
        { ...price, id: 31, providerPriceId: 'price_m', interval: 'month' },
        { ...price, id: 32, providerPriceId: 'price_y', interval: 'year' },
      ],
    } as unknown as BillingTierDTO
  }

  const UPGRADE = { name: 'billing.upgradeToTier' }

  it('keeps the page and typed text when the account is refreshed in the background', async () => {
    const { rerender } = render(<BillingPage />)
    fireEvent.change(await screen.findByLabelText('billing.redeemCoupon'), { target: { value: 'GIFT' } })
    auth.user = { id: 1, currentTenantId: 7 }
    rerender(<BillingPage />)
    await waitFor(() => expect(billingApi.getSubscription).toHaveBeenCalledTimes(2))
    expect(screen.getByLabelText('billing.redeemCoupon')).toHaveValue('GIFT')
    expect(billingApi.getTiers).toHaveBeenCalledTimes(1)
  })

  it('announces the free trial of a plan', async () => {
    billingApi.getTiers.mockResolvedValue([plan('usd', null, 14)])
    render(<BillingPage />)
    expect(await screen.findByText('billing.trialDays')).toBeInTheDocument()
  })

  it('announces the free trial to visitors without a workspace', async () => {
    auth.user = null
    billingApi.getTiers.mockResolvedValue([plan('usd', null, 14)])
    render(<BillingPage />)
    expect(await screen.findByText('billing.trialDays')).toBeInTheDocument()
  })

  it('announces no trial to a workspace that already had one, nor for a plan without one', async () => {
    billingApi.getSubscription.mockResolvedValue({ ...customer, trialAvailable: false })
    billingApi.getTiers.mockResolvedValue([plan('usd', null, 14)])
    const { unmount } = render(<BillingPage />)
    expect(await screen.findByText('billing.openPortal')).toBeInTheDocument()
    expect(screen.getByRole('button', UPGRADE)).toBeInTheDocument()
    expect(screen.queryByText('billing.trialDays')).not.toBeInTheDocument()
    unmount()

    billingApi.getSubscription.mockResolvedValue(customer)
    billingApi.getTiers.mockResolvedValue([plan('usd')])
    render(<BillingPage />)
    expect(await screen.findByText('billing.openPortal')).toBeInTheDocument()
    expect(screen.getByRole('button', UPGRADE)).toBeInTheDocument()
    expect(screen.queryByText('billing.trialDays')).not.toBeInTheDocument()
  })

  it('sells plans priced only in another currency than USD', async () => {
    billingApi.getTiers.mockResolvedValue([plan('eur')])
    render(<BillingPage />)
    expect(await screen.findByText('€19.99')).toBeInTheDocument()
    expect(screen.getByRole('button', UPGRADE)).toBeEnabled()
  })

  it('never checks out while the entered discount code is invalid', async () => {
    billingApi.getTiers.mockResolvedValue([plan('usd')])
    billingApi.validateDiscountCode.mockResolvedValue({ valid: false, message: 'Expired' })
    render(<BillingPage />)
    fireEvent.change(await screen.findByLabelText('billing.discountCode'), { target: { value: 'old' } })
    fireEvent.click(screen.getByRole('button', UPGRADE))
    await waitFor(() => expect(billingApi.validateDiscountCode).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', UPGRADE)).toBeEnabled())
    fireEvent.click(screen.getByRole('button', UPGRADE))
    await waitFor(() => expect(billingApi.validateDiscountCode).toHaveBeenCalledTimes(2))
    expect(billingApi.validateDiscountCode).toHaveBeenCalledWith('OLD', 31, 7)
    expect(billingApi.createCheckout).not.toHaveBeenCalled()
  })

  it('keeps the discount code while it is being checked', async () => {
    const check = Promise.withResolvers<Record<string, unknown>>()
    billingApi.getTiers.mockResolvedValue([plan('usd')])
    billingApi.validateDiscountCode.mockReturnValue(check.promise)
    render(<BillingPage />)
    fireEvent.change(await screen.findByLabelText('billing.discountCode'), { target: { value: 'save' } })
    fireEvent.click(screen.getByRole('button', UPGRADE))

    const clear = screen.getByRole('button', { name: 'billing.clearDiscountCode' })
    expect(clear).toBeDisabled()
    fireEvent.click(clear)
    await act(async () =>
      check.resolve({ valid: true, originalAmount: 1999, discountApplied: 500, discountedAmount: 1499 })
    )
    expect(screen.getByLabelText('billing.discountCode')).toHaveValue('SAVE')
    expect(screen.getByText('billing.discountApplied')).toBeInTheDocument()

    expect(clear).toBeEnabled()
    fireEvent.click(clear)
    expect(screen.queryByText('billing.discountApplied')).not.toBeInTheDocument()
  })

  it('names the tenant in a checkout and shows why the API refused it', async () => {
    billingApi.getTiers.mockResolvedValue([plan('usd')])
    billingApi.createCheckout.mockRejectedValue(new Error('A subscription is already active'))
    render(<BillingPage />)
    fireEvent.click(await screen.findByRole('button', UPGRADE))
    expect(await screen.findByRole('alert')).toHaveTextContent('A subscription is already active')
    expect(billingApi.createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ priceId: '31', tenantId: 7 })
    )
    expect(screen.getByRole('button', UPGRADE)).toBeEnabled()
  })

  it.each([
    [10, true],
    [null, false],
  ])('advertises a yearly saving of %s only when a plan has one', async (percent, shown) => {
    billingApi.getTiers.mockResolvedValue([plan('usd', percent)])
    render(<BillingPage />)
    await screen.findByRole('button', UPGRADE)
    expect(screen.queryAllByText('billing.saveUpTo')).toHaveLength(shown ? 1 : 0)
  })

  it('offers a retry when the plans cannot load', async () => {
    billingApi.getTiers.mockRejectedValueOnce(new Error('Plans are down')).mockResolvedValueOnce([plan('usd')])
    render(<BillingPage />)
    expect(await screen.findByText('Plans are down')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'common.tryAgain' }))
    expect(await screen.findByRole('button', UPGRADE)).toBeInTheDocument()
  })

  it.each([
    ['2026-02-06T12:00:00', 'billing.cancelSubscriptionUntil'],
    [null, 'billing.cancelSubscriptionDescription'],
  ])('explains until when access continues after a cancellation (%s)', async (expiresAt, text) => {
    billingApi.getSubscription.mockResolvedValue({
      ...customer,
      subscription: { status: 'active', providerSubscriptionId: 'sub_7', willRenew: true, expiresAt, tier: plan('usd').tier },
    })
    render(<BillingPage />)
    fireEvent.click(await screen.findByText('billing.cancelSubscription'))
    expect(await screen.findByRole('alertdialog')).toHaveTextContent(text)
  })

  it.each([
    ['renews', { willRenew: true, willPause: false }, 1],
    ['will pause, and can bill again', { willRenew: false, willPause: true }, 1],
    ['was cancelled', { willRenew: false, willPause: false }, 0],
  ])('offers the cancellation unless nothing is left to cancel: it %s', async (_case, next, buttons) => {
    billingApi.getSubscription.mockResolvedValue({
      ...customer,
      subscription: { status: 'active', providerSubscriptionId: 'sub_7', ...next, expiresAt: null, tier: plan('usd').tier },
    })
    render(<BillingPage />)
    expect(await screen.findByText('billing.openPortal')).toBeInTheDocument()
    expect(screen.queryAllByText('billing.cancelSubscription')).toHaveLength(buttons)
  })

  it.each([
    ['renews', { willRenew: true, willPause: false }, 'billing.renewsOn'],
    ['pauses', { willRenew: false, willPause: true }, 'billing.pausesOn'],
    ['was cancelled or granted for a limited time', { willRenew: false, willPause: false }, 'billing.accessUntil'],
  ])('names the end date of a subscription that %s', async (_case, next, shown) => {
    billingApi.getSubscription.mockResolvedValue({
      ...customer,
      subscription: { status: 'active', expiresAt: '2026-02-06T12:00:00', ...next, tier: plan('usd').tier },
    })
    render(<BillingPage />)
    expect((await screen.findByText(shown)).parentElement).toHaveTextContent(/2026/)
    expect(screen.queryAllByText(/^billing\.(renewsOn|pausesOn|accessUntil)$/)).toHaveLength(1)
  })

  it.each([
    [true, 1],
    [false, 0],
  ])('links a refused second checkout to the portal (can manage: %s)', async (canManage, buttons) => {
    billingApi.getTiers.mockResolvedValue([plan('usd')])
    billingApi.getSubscription.mockResolvedValue({ ...customer, canManage, hasPaymentMethod: canManage })
    billingApi.createCheckout.mockRejectedValue(
      Object.assign(new Error('Already subscribed'), { error: 'SubscriptionConflict' })
    )
    billingApi.createPortal.mockRejectedValue(new Error('Portal closed'))
    render(<BillingPage />)
    fireEvent.click(await screen.findByRole('button', UPGRADE))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Already subscribed')
    const portal = within(alert).queryAllByRole('button', { name: 'billing.openPortal' })
    expect(portal).toHaveLength(buttons)
    if (canManage) {
      fireEvent.click(portal[0])
      await screen.findByText('Portal closed')
      expect(billingApi.createPortal).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 7 }))
    }
  })

  it('redeems a coupon for the displayed tenant', async () => {
    billingApi.redeemCoupon.mockResolvedValue({ creditAmount: 500, newBalance: 2000, currency: 'usd' })
    render(<BillingPage />)
    fireEvent.change(await screen.findByLabelText('billing.redeemCoupon'), { target: { value: 'gift' } })
    fireEvent.click(screen.getByRole('button', { name: 'billing.redeem' }))
    expect(await screen.findByText('billing.couponRedeemed')).toBeInTheDocument()
    expect(billingApi.redeemCoupon).toHaveBeenCalledWith('GIFT', 7)
  })
})
