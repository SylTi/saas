import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AdminTiersPage from '@/app/admin/tiers/page'
import { ApiError } from '@/lib/api'
import { SKELETON_TRANSLATIONS } from '@/lib/i18n/skeleton-translations'

const { billing, i18n } = vi.hoisted(() => ({
  billing: {
    listTiers: vi.fn(),
    listTierPlugins: vi.fn(),
    createTier: vi.fn(),
    updateTier: vi.fn(),
    deleteTier: vi.fn(),
  },
  i18n: {
    locale: 'en-US',
    t: (key: string, values?: Record<string, unknown>): string =>
      values ? `${key}(${Object.values(values).join(',')})` : key,
  },
}))

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  adminBillingApi: billing,
}))
vi.mock('@/contexts/i18n-context', () => ({ useI18n: () => i18n }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

function tier(id: number, name: string, isActive = true): Record<string, unknown> {
  return { id, name, slug: name.toLowerCase(), level: id, isActive, plugins: [], inheritedPlugins: [] }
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
    billing.listTierPlugins.mockResolvedValue([
      { pluginId: 'mcp', displayName: 'AI assistants' },
      { pluginId: 'notes', displayName: 'Notes' },
    ])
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

  it('disables and deletes the free tier like any other', async () => {
    vi.stubGlobal('confirm', () => true)
    billing.listTiers.mockResolvedValue([tier(1, 'Free')])
    render(<AdminTiersPage />)
    billing.listTiers.mockResolvedValue([tier(1, 'Free', false)])
    fireEvent.click(within(await tierRow('Free')).getByRole('button', { name: 'adminTiers.disable' }))
    expect(await screen.findByRole('button', { name: 'adminTiers.enable' })).toBeInTheDocument()

    billing.listTiers.mockResolvedValue([])
    fireEvent.click(within(await tierRow('Free')).getByRole('button', { name: 'adminTiers.delete' }))
    expect(await screen.findByText('adminTiers.noTiers')).toBeInTheDocument()
    expect(billing.updateTier).toHaveBeenCalledWith(1, { isActive: false })
    expect(billing.deleteTier).toHaveBeenCalledWith(1)
  })

  it('says why the free tier cannot be deleted, and offers to deactivate it', async () => {
    vi.stubGlobal('confirm', () => true)
    const reason = 'It is used by 1 subscription (past ones included). Deactivate it instead.'
    billing.deleteTier.mockRejectedValue(new ApiError(409, 'ConflictError', reason))
    billing.listTiers.mockResolvedValue([tier(1, 'Free')])
    render(<AdminTiersPage />)
    fireEvent.click(within(await tierRow('Free')).getByRole('button', { name: 'adminTiers.delete' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(reason))
    const deactivate = within(await tierRow('Free')).getByRole('button', { name: 'adminTiers.disable' })
    expect(deactivate).toBeEnabled()
    // The button carries the word that the message uses
    expect(SKELETON_TRANSLATIONS.en['adminTiers.disable']).toBe('Deactivate')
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
    ['adminTiers.fieldLevel', '', 'adminTiers.levelRequired'],
  ])('refuses a new tier with %s "%s"', async (field, value, message) => {
    render(<AdminTiersPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'adminTiers.newTier' }))
    enter('adminTiers.fieldName', 'Max')
    enter('adminTiers.fieldSlug', 'max')
    enter('adminTiers.fieldLevel', '3')
    enter(field, value)
    fireEvent.click(screen.getByRole('button', { name: 'adminTiers.saveTier' }))

    expect(toast.error).toHaveBeenCalledExactlyOnceWith(message)
    expect(billing.createTier).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'adminTiers.saveTier' })).toBeEnabled()
  })

  it('makes the administrator choose the level of a new tier', async () => {
    render(<AdminTiersPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'adminTiers.newTier' }))
    expect(screen.getByLabelText('adminTiers.fieldLevel')).toHaveValue(null)
  })

  it('refuses an emptied level instead of saving level 0', async () => {
    render(<AdminTiersPage />)
    fireEvent.click(within(await tierRow('Pro')).getByRole('button', { name: 'adminTiers.edit' }))
    enter('adminTiers.fieldLevel', '')
    fireEvent.click(screen.getByRole('button', { name: 'adminTiers.saveTier' }))

    expect(toast.error).toHaveBeenCalledExactlyOnceWith('adminTiers.levelRequired')
    expect(billing.updateTier).not.toHaveBeenCalled()
  })

  it('saves level 0 when it is entered, and shows why the API refuses it', async () => {
    const reason = 'A paid tier needs a level above 0'
    billing.updateTier.mockRejectedValue(new ApiError(400, 'ValidationError', reason))
    render(<AdminTiersPage />)
    fireEvent.click(within(await tierRow('Pro')).getByRole('button', { name: 'adminTiers.edit' }))
    enter('adminTiers.fieldLevel', '0')
    fireEvent.click(screen.getByRole('button', { name: 'adminTiers.saveTier' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(reason))
    expect(billing.updateTier).toHaveBeenCalledWith(2, expect.objectContaining({ level: 0 }))
  })

  it('shows the plugins inherited from a lower tier as included and locked, and saves only its own', async () => {
    billing.listTiers.mockResolvedValue([
      { ...tier(1, 'Basic'), plugins: ['mcp'] },
      {
        ...tier(2, 'Pro'),
        inheritedPlugins: [{ pluginId: 'mcp', fromTier: { id: 1, slug: 'basic', name: 'Basic' } }],
      },
    ])
    render(<AdminTiersPage />)
    fireEvent.click(within(await tierRow('Pro')).getByRole('button', { name: 'adminTiers.edit' }))

    const inherited = screen.getByLabelText('AI assistants')
    expect(inherited).toBeChecked()
    expect(inherited).toBeDisabled()
    expect(screen.getByText('adminTiers.pluginInherited(Basic)')).toBeInTheDocument()
    const own = screen.getByLabelText('Notes')
    expect(own).not.toBeChecked()
    expect(own).toBeEnabled()

    fireEvent.click(own)
    fireEvent.click(screen.getByRole('button', { name: 'adminTiers.saveTier' }))

    await waitFor(() => expect(billing.updateTier).toHaveBeenCalledTimes(1))
    expect(billing.updateTier.mock.calls[0][1].plugins).toEqual(['notes'])
  })

  it('a tier that inherits nothing can drop the plugins it includes', async () => {
    billing.listTiers.mockResolvedValue([{ ...tier(1, 'Basic'), plugins: ['mcp'] }])
    render(<AdminTiersPage />)
    fireEvent.click(within(await tierRow('Basic')).getByRole('button', { name: 'adminTiers.edit' }))

    const included = screen.getByLabelText('AI assistants')
    expect(included).toBeChecked()
    expect(included).toBeEnabled()
    expect(screen.queryByText(/adminTiers.pluginInherited/)).not.toBeInTheDocument()

    fireEvent.click(included)
    fireEvent.click(screen.getByRole('button', { name: 'adminTiers.saveTier' }))

    await waitFor(() => expect(billing.updateTier).toHaveBeenCalledTimes(1))
    expect(billing.updateTier.mock.calls[0][1].plugins).toEqual([])
  })

  it('creates a tier with the plugins it includes', async () => {
    billing.createTier.mockResolvedValue(undefined)
    render(<AdminTiersPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'adminTiers.newTier' }))
    enter('adminTiers.fieldName', 'Max')
    enter('adminTiers.fieldSlug', 'max')
    enter('adminTiers.fieldLevel', '3')
    fireEvent.click(screen.getByLabelText('AI assistants'))
    fireEvent.click(screen.getByRole('button', { name: 'adminTiers.saveTier' }))

    await waitFor(() =>
      expect(billing.createTier).toHaveBeenCalledWith(expect.objectContaining({ plugins: ['mcp'] })),
    )
  })

  it('scrolls the fields between a title and buttons that stay on screen', async () => {
    render(<AdminTiersPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'adminTiers.newTier' }))
    const dialog = screen.getByRole('dialog')
    const fields = screen.getByLabelText('AI assistants').closest('.overflow-y-auto')

    expect(dialog).toHaveClass('max-h-[calc(100%-2rem)]', 'grid-rows-[auto_minmax(0,1fr)_auto]')
    expect(fields?.parentElement).toBe(dialog)
    expect(fields).not.toContainElement(screen.getByText('adminTiers.createTier'))
    expect(fields).not.toContainElement(screen.getByRole('button', { name: 'adminTiers.saveTier' }))
  })

  it('says when no plugin can be included', async () => {
    billing.listTierPlugins.mockResolvedValue([])
    render(<AdminTiersPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'adminTiers.newTier' }))

    expect(screen.getByText('adminTiers.noPlugins')).toBeInTheDocument()
  })
})
