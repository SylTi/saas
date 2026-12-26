import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AdminStripePage from '@/app/admin/stripe/page'

const { billing, i18n } = vi.hoisted(() => ({
  billing: {
    listProducts: vi.fn(),
    listPrices: vi.fn(),
    listTiers: vi.fn(),
    deleteProduct: vi.fn(),
    createPrice: vi.fn(),
  },
  i18n: {
    locale: 'en-US',
    t: (key: string, values?: { name?: string }): string => (values?.name ? `${key}:${values.name}` : key),
  },
}))

vi.mock('@/lib/api', () => ({
  adminBillingApi: billing,
  ApiError: class ApiError extends Error {},
}))
vi.mock('@/contexts/i18n-context', () => ({ useI18n: () => i18n }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

// Same shape as the API response: flat tier fields, no nested `tier` object.
function product(id: number, tierId: number, name: string, provider = 'stripe'): Record<string, unknown> {
  return {
    id,
    tierId,
    tierSlug: name.toLowerCase(),
    tierName: name,
    provider,
    providerProductId: `prod_${id}`,
  }
}

describe('admin stripe products', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    billing.listTiers.mockResolvedValue([
      { id: 1, slug: 'basic', name: 'Basic' },
      { id: 2, slug: 'pro', name: 'Pro' },
    ])
    billing.listProducts.mockResolvedValue([product(11, 1, 'Basic'), product(12, 2, 'Pro')])
    billing.listPrices.mockResolvedValue([
      {
        id: 21,
        productId: 11,
        provider: 'stripe',
        providerPriceId: 'price_21',
        interval: 'month',
        currency: 'usd',
        unitAmount: 1000,
        taxBehavior: 'exclusive',
        isActive: true,
        trialDays: null,
      },
    ])
    billing.deleteProduct.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('names the tier of each product and price', async () => {
    render(<AdminStripePage />)

    const proRow = (await screen.findByText('prod_12')).closest('tr')!
    expect(within(proRow).getByText('Pro')).toBeInTheDocument()
    expect(within(proRow).getByText('(pro)')).toBeInTheDocument()
    expect(within(screen.getByText('price_21').closest('tr')!).getByText('Basic')).toBeInTheDocument()
    expect(screen.queryByText('adminStripe.unknown')).not.toBeInTheDocument()
  })

  it('names the tier in the delete confirmation', async () => {
    const confirmDelete = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmDelete)
    render(<AdminStripePage />)

    const proRow = (await screen.findByText('prod_12')).closest('tr')!
    fireEvent.click(within(proRow).getAllByRole('button')[2])

    expect(confirmDelete).toHaveBeenCalledWith('adminStripe.confirmDeleteProduct:Pro')
    await waitFor(() => expect(billing.deleteProduct).toHaveBeenCalledWith(12))
  })

  it('offers a retry instead of an empty list after a network failure', async () => {
    billing.listTiers.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    render(<AdminStripePage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('adminStripe.fetchError')
    fireEvent.click(screen.getByRole('button', { name: 'common.tryAgain' }))
    expect(await screen.findByText('prod_12')).toBeInTheDocument()
  })

  it('names the icon buttons', async () => {
    render(<AdminStripePage />)
    expect(await screen.findByRole('button', { name: 'adminStripe.editProductNamed:Pro' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'adminStripe.deleteProductNamed:Pro' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'adminStripe.deletePriceNamed' })).toBeInTheDocument()
  })

  it('shows the free trial of each price', async () => {
    billing.listPrices.mockResolvedValue([
      { id: 21, productId: 11, provider: 'stripe', providerPriceId: 'price_21', interval: 'month',
        currency: 'usd', unitAmount: 1000, taxBehavior: 'exclusive', isActive: true, trialDays: 14 },
      { id: 22, productId: 12, provider: 'stripe', providerPriceId: 'price_22', interval: 'year',
        currency: 'usd', unitAmount: 9000, taxBehavior: 'exclusive', isActive: true, trialDays: null },
    ])
    render(<AdminStripePage />)

    const withTrial = (await screen.findByText('price_21')).closest('tr')!
    expect(within(withTrial).getByText('adminStripe.trialDaysValue')).toBeInTheDocument()
    expect(within(screen.getByText('price_22').closest('tr')!).getByText('adminStripe.noTrial')).toBeInTheDocument()
  })

  function openPriceDialog(row: HTMLElement): HTMLElement {
    fireEvent.click(within(row).getByRole('button', { name: /adminStripe.addPrice/ }))
    return screen.getByRole('dialog')
  }

  it('creates a price with a free trial', async () => {
    billing.createPrice.mockResolvedValue({})
    render(<AdminStripePage />)
    const dialog = openPriceDialog((await screen.findByText('prod_12')).closest('tr')!)

    fireEvent.change(within(dialog).getByLabelText('adminStripe.fieldStripePriceId'), { target: { value: 'price_new' } })
    fireEvent.change(within(dialog).getByLabelText('adminStripe.fieldAmountCents'), { target: { value: '1999' } })
    fireEvent.change(within(dialog).getByLabelText('adminStripe.fieldTrialDays'), { target: { value: '14' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'adminStripe.addPrice' }))

    await waitFor(() => expect(billing.createPrice).toHaveBeenCalledWith(
      expect.objectContaining({ productId: 12, provider: 'stripe', providerPriceId: 'price_new', trialDays: 14 }),
    ))
  })

  it('creates a price without a trial when none is entered', async () => {
    billing.createPrice.mockResolvedValue({})
    render(<AdminStripePage />)
    const dialog = openPriceDialog((await screen.findByText('prod_12')).closest('tr')!)

    fireEvent.change(within(dialog).getByLabelText('adminStripe.fieldStripePriceId'), { target: { value: 'price_new' } })
    fireEvent.change(within(dialog).getByLabelText('adminStripe.fieldAmountCents'), { target: { value: '1999' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'adminStripe.addPrice' }))

    await waitFor(() => expect(billing.createPrice).toHaveBeenCalledWith(expect.objectContaining({ trialDays: null })))
  })

  it('explains that a provider without checkout trials configures them itself', async () => {
    billing.listProducts.mockResolvedValue([product(13, 1, 'Basic', 'paddle')])
    render(<AdminStripePage />)
    const dialog = openPriceDialog((await screen.findByText('prod_13')).closest('tr')!)

    expect(within(dialog).getByLabelText('adminStripe.fieldTrialDays')).toBeDisabled()
    expect(within(dialog).getByText('adminStripe.trialNotSupported')).toBeInTheDocument()
  })
})
