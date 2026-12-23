import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AdminTiersPage from '@/app/admin/tiers/page'

const { billing, i18n } = vi.hoisted(() => ({
  billing: {
    listTiers: vi.fn(),
    updateTier: vi.fn(),
    deleteTier: vi.fn(),
  },
  i18n: { locale: 'en-US', t: (key: string): string => key },
}))

vi.mock('@/lib/api', () => ({
  adminBillingApi: billing,
  ApiError: class ApiError extends Error {},
}))
vi.mock('@/contexts/i18n-context', () => ({ useI18n: () => i18n }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

function tier(id: number, name: string, isActive = true): Record<string, unknown> {
  return { id, name, slug: name.toLowerCase(), level: id, isActive }
}

async function tierRow(name: string): Promise<HTMLElement> {
  return (await screen.findByText(name)).closest('tr')!
}

describe('admin tiers', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    billing.listTiers.mockResolvedValue([tier(1, 'Basic'), tier(2, 'Pro')])
    billing.updateTier.mockResolvedValue(undefined)
    billing.deleteTier.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('reloads the list after a tier is disabled', async () => {
    render(<AdminTiersPage />)
    const row = await tierRow('Pro')
    billing.listTiers.mockResolvedValue([tier(1, 'Basic'), tier(2, 'Pro', false)])

    fireEvent.click(within(row).getByRole('button', { name: 'adminTiers.disable' }))

    expect(await screen.findByRole('button', { name: 'adminTiers.enable' })).toBeInTheDocument()
    expect(billing.updateTier).toHaveBeenCalledWith(2, { isActive: false })
    expect(billing.listTiers).toHaveBeenCalledTimes(2)
  })

  it('removes a deleted tier from the list', async () => {
    vi.stubGlobal('confirm', () => true)
    render(<AdminTiersPage />)
    const row = await tierRow('Basic')
    billing.listTiers.mockResolvedValue([tier(2, 'Pro')])

    fireEvent.click(within(row).getByRole('button', { name: 'adminTiers.delete' }))

    await waitFor(() => expect(screen.queryByText('Basic')).not.toBeInTheDocument())
    expect(billing.deleteTier).toHaveBeenCalledWith(1)
    expect(screen.getByText('Pro')).toBeInTheDocument()
  })

  it('offers a retry instead of an empty list after a network failure', async () => {
    billing.listTiers.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    render(<AdminTiersPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('adminTiers.fetchError')
    fireEvent.click(screen.getByRole('button', { name: 'common.tryAgain' }))
    expect(await screen.findByText('Pro')).toBeInTheDocument()
  })
})
