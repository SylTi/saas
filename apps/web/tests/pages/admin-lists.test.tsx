import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AdminDashboardPage from '@/app/admin/dashboard/page'
import AdminTenantsPage from '@/app/admin/tenants/page'
import AdminUsersPage from '@/app/admin/users/page'
import { ApiError } from '@/lib/api'

const { auth, api, users, tenants, listTiers, router, toast, i18n } = vi.hoisted(() => ({
  auth: { user: { id: 1, currentTenantId: 99 }, refreshUser: vi.fn() },
  api: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
  users: { listPage: vi.fn() },
  tenants: { listPage: vi.fn(), updateTier: vi.fn(), getQuotas: vi.fn(), updateQuotas: vi.fn() },
  listTiers: vi.fn(),
  router: { push: vi.fn(), refresh: vi.fn() },
  toast: { error: vi.fn(), success: vi.fn() },
  i18n: {
    locale: 'en',
    t: (key: string, values?: Record<string, unknown>): string =>
      values ? `${key}(${Object.values(values).join(',')})` : key,
  },
}))

vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/' }))
vi.mock('@/contexts/auth-context', () => ({ useAuth: () => auth }))
vi.mock('@/contexts/i18n-context', () => ({ useI18n: () => i18n }))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api,
  adminUsersApi: users,
  adminTenantsApi: tenants,
  adminBillingApi: { listTiers },
}))

const NEXT = { name: 'common.pagination.next' }

function meta(currentPage: number): Record<string, number> {
  return { total: 21, perPage: 20, currentPage, lastPage: 2 }
}

function adminUser(id: number): Record<string, unknown> {
  return { id, email: `user${id}@example.com`, role: 'user', createdAt: '2026-01-05T12:00:00' }
}

function adminTenant(id: number): Record<string, unknown> {
  return {
    id,
    name: `Tenant ${id}`,
    slug: `tenant-${id}`,
    type: 'team',
    memberCount: 1,
    subscriptionTier: 'free',
    subscriptionTierName: 'Free',
    subscriptionExpiresAt: null,
    balance: 1000,
    balanceCurrency: 'jpy',
    maxMembers: null,
    createdAt: '2026-01-05T12:00:00',
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  users.listPage
    .mockReset()
    .mockImplementation(async (page: number) => ({ data: [adminUser(page)], meta: meta(page) }))
  tenants.listPage
    .mockReset()
    .mockImplementation(async (page: number) => ({ data: [adminTenant(page)], meta: meta(page) }))
  tenants.updateTier.mockReset().mockResolvedValue(undefined)
  api.get.mockReset()
  api.post.mockReset().mockResolvedValue({})
  listTiers.mockReset().mockResolvedValue([
    { id: 1, slug: 'free', name: 'Free', level: 0, isActive: true },
    { id: 2, slug: 'pro', name: 'Pro', level: 1, isActive: true },
  ])
})

describe('admin users', () => {
  it('reaches the users after the first page, and stays there after an action', async () => {
    render(<AdminUsersPage />)
    expect(await screen.findByText('user1@example.com')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', NEXT))
    expect(await screen.findByText('user2@example.com')).toBeInTheDocument()
    expect(users.listPage.mock.calls).toEqual([[1], [2]])

    fireEvent.click(screen.getByRole('button', { name: 'adminUsers.verify' }))
    await waitFor(() => expect(users.listPage.mock.calls).toEqual([[1], [2], [2]]))
  })
})

describe('admin tenants', () => {
  it('reaches the tenants after the first page', async () => {
    render(<AdminTenantsPage />)
    expect(await screen.findByText('Tenant 1')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', NEXT))
    expect(await screen.findByText('Tenant 2')).toBeInTheDocument()
    expect(tenants.listPage.mock.calls).toEqual([[1], [2]])
  })

  it('shows a balance without decimals in its real amount', async () => {
    render(<AdminTenantsPage />)
    expect(await screen.findByText('¥1,000')).toBeInTheDocument()
  })

  it('changes a tier only after confirmation', async () => {
    render(<AdminTenantsPage />)
    const choosePro = async (): Promise<void> => {
      const select = await screen.findByRole('combobox', { name: 'adminTenants.tierOf(Tenant 1)' })
      fireEvent.keyDown(select, { key: 'Enter' })
      fireEvent.keyDown(await screen.findByRole('option', { name: 'Pro' }), { key: 'Enter' })
      expect(await screen.findByRole('alertdialog')).toHaveTextContent(
        'adminTenants.tierConfirmDescription(Tenant 1,Pro)'
      )
    }

    await choosePro()
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(tenants.updateTier).not.toHaveBeenCalled()

    await choosePro()
    fireEvent.click(screen.getByRole('button', { name: 'adminTenants.tierConfirmAction' }))
    await waitFor(() =>
      expect(tenants.updateTier).toHaveBeenCalledWith(1, { subscriptionTier: 'pro' })
    )
    await waitFor(() => expect(tenants.listPage).toHaveBeenCalledTimes(2))
  })
})

describe('admin tenants without a free tier', () => {
  it('tells a tenant without a plan from one that keeps the deactivated free tier', async () => {
    tenants.listPage.mockResolvedValue({
      data: [{ ...adminTenant(1), subscriptionTierName: 'No plan' }, adminTenant(2)],
      meta: meta(1),
    })
    render(<AdminTenantsPage />)
    expect(await screen.findByRole('combobox', { name: 'adminTenants.tierOf(Tenant 1)' })).toHaveTextContent('No plan')
    expect(screen.getByRole('combobox', { name: 'adminTenants.tierOf(Tenant 2)' })).toHaveTextContent('Free')
  })

  it('offers "No plan" instead of inactive tiers, also to a tenant that keeps the free one', async () => {
    listTiers.mockResolvedValue([
      { id: 1, slug: 'free', name: 'Free', level: 0, isActive: false },
      { id: 2, slug: 'pro', name: 'Pro', level: 1, isActive: true },
      { id: 3, slug: 'old', name: 'Old', level: 2, isActive: false },
    ])
    render(<AdminTenantsPage />)
    const select = await screen.findByRole('combobox', { name: 'adminTenants.tierOf(Tenant 1)' })
    expect(select).toHaveTextContent('Free')

    fireEvent.keyDown(select, { key: 'Enter' })
    const options = await screen.findAllByRole('option')
    expect(options.map((option) => option.textContent)).toEqual(['adminTenants.noPlan', 'Pro'])
    fireEvent.keyDown(options[0], { key: 'Enter' })
    fireEvent.click(await screen.findByRole('button', { name: 'adminTenants.tierConfirmAction' }))
    await waitFor(() =>
      expect(tenants.updateTier).toHaveBeenCalledWith(1, { subscriptionTier: 'free' })
    )
  })

  it('names a tenant without a subscription, and can take a plan away', async () => {
    listTiers.mockResolvedValue([{ id: 2, slug: 'pro', name: 'Pro', level: 1, isActive: true }])
    tenants.listPage.mockResolvedValue({
      data: [
        { ...adminTenant(1), subscriptionTierName: 'No plan' },
        { ...adminTenant(2), subscriptionTier: 'pro', subscriptionTierName: 'Pro' },
      ],
      meta: meta(1),
    })
    render(<AdminTenantsPage />)
    const select = (id: number): HTMLElement =>
      screen.getByRole('combobox', { name: `adminTenants.tierOf(Tenant ${id})` })
    expect(await screen.findByText('Tenant 1')).toBeInTheDocument()
    expect(select(1)).toHaveTextContent('No plan')

    fireEvent.keyDown(select(2), { key: 'Enter' })
    fireEvent.keyDown(await screen.findByRole('option', { name: 'adminTenants.noPlan' }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('button', { name: 'adminTenants.tierConfirmAction' }))
    await waitFor(() =>
      expect(tenants.updateTier).toHaveBeenCalledWith(2, { subscriptionTier: 'free' })
    )
  })
})

describe('admin tenant limits', () => {
  const limits = {
    maxMembers: 3,
    quotaOverrides: { maxPendingInvitations: 11, maxAuthTokensPerTenant: 12, maxAuthTokensPerUser: null },
    effectiveLimits: { members: 21, pendingInvitations: 22, authTokensPerTenant: 23, authTokensPerUser: null },
  }
  const fields = [
    ['adminTenants.maxMembers', '3', '21'],
    ['adminTenants.maxPendingInvitations', '11', '22'],
    ['adminTenants.maxTokensPerTenant', '12', '23'],
    ['adminTenants.maxTokensPerUser', '', 'adminTenants.tierDefaultUnlimited'],
  ]

  async function openLimits(): Promise<void> {
    tenants.getQuotas.mockReset().mockResolvedValue(limits)
    render(<AdminTenantsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'adminTenants.limits' }))
    await screen.findByLabelText('adminTenants.maxMembers')
  }

  it('shows and saves each limit', async () => {
    tenants.updateQuotas.mockReset().mockResolvedValue(limits)
    await openLimits()
    for (const [index, [label, value, effective]] of fields.entries()) {
      const input = screen.getByLabelText(label)
      expect(input).toHaveValue(value)
      expect(input.parentElement).toHaveTextContent(`adminTenants.effective ${effective}`)
      fireEvent.change(input, { target: { value: index === 1 ? '' : `${40 + index}` } })
    }
    fireEvent.click(screen.getByRole('button', { name: 'adminTenants.saveLimits' }))

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('adminTenants.quotasUpdateSuccess'))
    expect(tenants.updateQuotas).toHaveBeenCalledWith(1, {
      maxMembers: 40,
      maxPendingInvitations: null,
      maxAuthTokensPerTenant: 42,
      maxAuthTokensPerUser: 43,
    })
  })

  it.each([
    ['an invalid limit', '0', null, 'adminTenants.limitValidationError'],
    ['a refusal of the API', '5', new ApiError(422, 'Error', 'Too many'), 'Too many'],
    ['a network failure', '5', new TypeError('Failed to fetch'), 'Failed to fetch'],
    ['anything else', '5', 'odd', 'adminTenants.quotasUpdateError'],
  ])('explains %s', async (_, value, failure, message) => {
    tenants.updateQuotas.mockReset().mockRejectedValue(failure)
    await openLimits()
    fireEvent.change(screen.getByLabelText('adminTenants.maxMembers'), { target: { value } })
    fireEvent.click(screen.getByRole('button', { name: 'adminTenants.saveLimits' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(message))
    expect(tenants.updateQuotas).toHaveBeenCalledTimes(failure === null ? 0 : 1)
  })
})

const stats = {
  totalUsers: 40,
  verifiedUsers: 10,
  mfaEnabledUsers: 4,
  newUsersThisMonth: 1,
  activeUsersThisWeek: 2,
  usersByRole: [],
}

it('admin dashboard sums up the users', async () => {
  api.get.mockResolvedValue({ data: stats })
  render(<AdminDashboardPage />)
  for (const text of ['40', 'adminDashboard.newUsersThisMonth(1)', '10', 'adminDashboard.verificationRate(25)', '4', 'adminDashboard.adoptionRate(10)', '2', 'adminDashboard.uniqueLogins']) {
    expect(await screen.findByText(text)).toBeInTheDocument()
  }
})

describe.each([
  ['users', AdminUsersPage, users.listPage, 'adminUsers.fetchError', 'user1@example.com'],
  ['tenants', AdminTenantsPage, tenants.listPage, 'adminTenants.fetchError', 'Tenant 1'],
  ['dashboard', AdminDashboardPage, api.get, 'adminDashboard.loadStatsError', '40'],
])('admin %s failures', (_, Page, load, fallback, content) => {
  beforeEach(() => {
    if (load === api.get) api.get.mockResolvedValue({ data: stats })
  })

  it('offers a retry after a network failure', async () => {
    load.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    render(<Page />)
    expect(await screen.findByRole('alert')).toHaveTextContent(fallback)
    fireEvent.click(screen.getByRole('button', { name: 'common.tryAgain' }))
    expect(await screen.findByText(content)).toBeInTheDocument()
    expect(router.push).not.toHaveBeenCalled()
  })

  it('leaves when the API refuses access', async () => {
    load.mockRejectedValueOnce(new ApiError(403, 'Forbidden', 'Admins only'))
    render(<Page />)
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/dashboard'))
    expect(toast.error).toHaveBeenCalledWith('Admins only')
  })
})
