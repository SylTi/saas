import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AdminTiersPage from '@/app/admin/tiers/page'

const { billing, i18n } = vi.hoisted(() => ({
  billing: {
    listTiers: vi.fn(),
    createTier: vi.fn(),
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

function enter(label: string, value: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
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

  it('edits the default quotas inside the features and keeps the other features', async () => {
    const quotas = { max_pending_invitations: 3, maxAuthTokensPerTenant: 4, maxAuthTokensPerUser: 5, seats: 9 }
    billing.listTiers.mockResolvedValue([{ ...tier(1, 'Basic'), features: { api_access: true, quotas } }])
    render(<AdminTiersPage />)
    fireEvent.click(within(await tierRow('Basic')).getByRole('button', { name: 'adminTiers.edit' }))
    expect(screen.getByLabelText('adminTiers.maxPendingInvitations')).toHaveValue(3)
    expect(screen.getByLabelText('adminTiers.maxTokensPerTenant')).toHaveValue(4)
    expect(screen.getByLabelText('adminTiers.maxTokensPerUser')).toHaveValue(5)

    enter('adminTiers.maxPendingInvitations', '30')
    enter('adminTiers.maxTokensPerTenant', '')
    fireEvent.click(screen.getByRole('button', { name: 'adminTiers.saveTier' }))

    await waitFor(() => expect(billing.updateTier).toHaveBeenCalledTimes(1))
    expect(billing.updateTier.mock.calls[0][1].features).toEqual({
      api_access: true,
      quotas: { seats: 9, maxPendingInvitations: 30, maxAuthTokensPerUser: 5 },
    })
  })

  it.each([
    ['adminTiers.maxPendingInvitations', '0', 'adminTiers.maxPendingInvitationsValidation'],
    ['adminTiers.maxTokensPerTenant', '-1', 'adminTiers.maxTokensPerTenantValidation'],
    ['adminTiers.maxTokensPerUser', '1.5', 'adminTiers.maxTokensPerUserValidation'],
    ['adminTiers.fieldFeaturesJson', '[]', 'adminTiers.featuresMustBeJsonObject'],
    ['adminTiers.fieldFeaturesJson', '{', 'adminTiers.featuresMustBeValidJson'],
    ['adminTiers.fieldSlug', ' ', 'adminTiers.slugNameRequired'],
    ['adminTiers.fieldName', ' ', 'adminTiers.slugNameRequired'],
  ])('refuses a new tier with %s "%s"', async (field, value, message) => {
    render(<AdminTiersPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'adminTiers.newTier' }))
    enter('adminTiers.fieldName', 'Max')
    enter('adminTiers.fieldSlug', 'max')
    enter(field, value)
    fireEvent.click(screen.getByRole('button', { name: 'adminTiers.saveTier' }))

    expect(toast.error).toHaveBeenCalledExactlyOnceWith(message)
    expect(billing.createTier).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'adminTiers.saveTier' })).toBeEnabled()
  })
})
