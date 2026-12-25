import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import DashboardPage from '@/app/dashboard/page'
import { ApiError } from '@/lib/api'

const { auth, get, getTiers, router, toast, i18n } = vi.hoisted(() => ({
  auth: { user: null as Record<string, unknown> | null, isLoading: false },
  get: vi.fn(),
  getTiers: vi.fn(),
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
  api: { get },
  billingApi: { getTiers },
}))

function account(): Record<string, unknown> {
  const free = { id: 1, slug: 'free', name: 'Free', level: 0, features: null }
  return {
    id: 1,
    email: 'me@example.com',
    fullName: 'Me',
    role: 'user',
    currentTenantId: 7,
    currentTenant: null,
    effectiveSubscriptionTier: free,
  }
}

const stats = {
  accountAgeDays: 3,
  totalLogins: 4,
  lastLoginAt: null,
  emailVerified: true,
  mfaEnabled: false,
  connectedAccounts: 0,
  recentActivity: [
    { method: 'password', success: true, ipAddress: '127.0.0.1', createdAt: '2026-01-05T12:00:00' },
  ],
}

const tiers = [
  { tier: { id: 1, slug: 'free', name: 'Free', level: 0, features: null }, prices: [] },
  { tier: { id: 2, slug: 'pro', name: 'Pro', level: 1, features: null }, prices: [] },
]

describe('dashboard page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    auth.user = account()
    get.mockReset().mockResolvedValue({ data: stats })
    getTiers.mockReset().mockResolvedValue(tiers)
  })

  it('links Upgrade to the billing page', async () => {
    render(<DashboardPage />)
    const links = await screen.findAllByRole('link', { name: 'dashboard.upgrade' })
    for (const link of links) expect(link).toHaveAttribute('href', '/billing')
  })

  it('loads once while the account is refreshed in the background', async () => {
    const { rerender } = render(<DashboardPage />)
    await screen.findAllByRole('link', { name: 'dashboard.upgrade' })
    auth.user = account()
    rerender(<DashboardPage />)
    expect(screen.getAllByRole('link', { name: 'dashboard.upgrade' }).length).toBeGreaterThan(0)
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('offers a retry when it cannot load', async () => {
    get.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    render(<DashboardPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('dashboard.fetchError')
    fireEvent.click(screen.getByRole('button', { name: 'common.tryAgain' }))
    expect((await screen.findAllByRole('link', { name: 'dashboard.upgrade' })).length).toBeGreaterThan(0)
  })

  it('goes to the login page when the session has ended', async () => {
    get.mockRejectedValue(new ApiError(401, 'Unauthorized', 'Sign in'))
    render(<DashboardPage />)
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/login'))
  })

  it('names "No plan" and locks every plan when there is no free tier', async () => {
    const none = { id: 0, slug: 'free', name: 'No plan', level: 0, features: null }
    auth.user = { ...account(), effectiveSubscriptionTier: none }
    getTiers.mockResolvedValue([tiers[1]])
    render(<DashboardPage />)
    expect(await screen.findAllByText('No plan')).toHaveLength(2)
    expect(screen.getByText('dashboard.upgradeToUnlock(Pro)')).toBeInTheDocument()
    expect(screen.queryByText('dashboard.haveAccessToTier(Pro)')).not.toBeInTheDocument()
  })

  it('sums up the account', async () => {
    render(<DashboardPage />)
    for (const text of ['dashboard.days(3)', 'dashboard.memberSinceSignup', '4', 'dashboard.successfulSignIns', 'dashboard.basic', 'dashboard.twoFactorDisabled']) {
      expect(await screen.findByText(text)).toBeInTheDocument()
    }
  })
})
