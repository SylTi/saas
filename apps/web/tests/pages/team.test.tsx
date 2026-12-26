import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import TeamPage from '@/app/team/page'
import { ApiError } from '@/lib/api'

const { auth, tenants, router, toast, i18n } = vi.hoisted(() => ({
  auth: { user: null as Record<string, unknown> | null, isLoading: false },
  tenants: {
    get: vi.fn(),
    getInvitations: vi.fn(),
    sendInvitation: vi.fn(),
    cancelInvitation: vi.fn(),
    removeMember: vi.fn(),
  },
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
  tenantsApi: tenants,
}))

function signIn(tenantId: number | null = 7, level = 1): Record<string, unknown> {
  return { id: 1, currentTenantId: tenantId, effectiveSubscriptionTier: { level } }
}

function tenant(role: string, name = 'Acme'): Record<string, unknown> {
  const member = (userId: number, memberRole: string, email: string): Record<string, unknown> => ({
    id: userId,
    userId,
    role: memberRole,
    createdAt: '2026-01-05T12:00:00',
    user: { id: userId, email, fullName: null },
  })
  return {
    id: 7,
    name,
    slug: 'acme',
    type: 'team',
    createdAt: '2026-01-05T12:00:00',
    members: [member(1, role, 'me@example.com'), member(2, 'member', 'other@example.com')],
  }
}

const invitation = {
  id: 5,
  email: 'guest@example.com',
  role: 'member',
  status: 'pending',
  isExpired: false,
  expiresAt: '2026-02-06T12:00:00',
}

describe('team page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    auth.user = signIn()
    auth.isLoading = false
    tenants.get.mockReset().mockResolvedValue(tenant('owner'))
    tenants.getInvitations.mockReset().mockResolvedValue([invitation])
  })

  it.each(['member', 'viewer'])('lets a %s, who may not list invitations, read the team', async (role) => {
    tenants.get.mockResolvedValue(tenant(role))
    tenants.getInvitations.mockRejectedValue(new ApiError(403, 'Forbidden', 'Not allowed'))
    render(<TeamPage />)

    expect(await screen.findByText('other@example.com')).toBeInTheDocument()
    expect(router.push).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('team.emailAddress')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'team.removeMemberNamed(other@example.com)' })
    ).not.toBeInTheDocument()
  })

  it('names every control of the owner and formats dates', async () => {
    render(<TeamPage />)
    expect(await screen.findByLabelText('team.emailAddress')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'team.role' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'team.roleOf(other@example.com)' })).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'team.removeMemberNamed(other@example.com)' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'team.cancelInvitationFor(guest@example.com)' })
    ).toBeInTheDocument()
    expect(screen.getByText('Feb 6, 2026')).toBeInTheDocument()
  })

  it.each([
    ['the team', (): unknown => tenants.get.mockRejectedValueOnce(new ApiError(500, 'Error', 'Server error'))],
    ['the invitations', (): unknown => tenants.getInvitations.mockRejectedValueOnce(new ApiError(500, 'Error', 'Server error'))],
  ])('offers a retry after a server error on %s', async (_, fail) => {
    fail()
    render(<TeamPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Server error')
    expect(router.push).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'common.tryAgain' }))
    expect(await screen.findByText('other@example.com')).toBeInTheDocument()
  })

  it.each([
    [401, '/login'],
    [403, '/dashboard'],
  ])('leaves when the team answers %i', async (status, target) => {
    tenants.get.mockRejectedValue(new ApiError(status, 'Error', 'No'))
    render(<TeamPage />)
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(target))
  })

  it.each([
    [null, 1, 'team.notPartOfTenant'],
    [7, 0, 'team.requiresPaidTier'],
  ])('leaves without loading for tenant %s on tier level %i', async (tenantId, level, reason) => {
    auth.user = signIn(tenantId, level)
    render(<TeamPage />)
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/dashboard'))
    expect(toast.error).toHaveBeenCalledWith(reason)
    expect(tenants.get).not.toHaveBeenCalled()
  })

  it('keeps the page and typed text when the account is refreshed in the background', async () => {
    const { rerender } = render(<TeamPage />)
    fireEvent.change(await screen.findByLabelText('team.emailAddress'), { target: { value: 'new@' } })
    auth.user = signIn()
    rerender(<TeamPage />)
    expect(screen.getByLabelText('team.emailAddress')).toHaveValue('new@')
    expect(tenants.get).toHaveBeenCalledTimes(1)
  })

  it('ignores the previous tenant when its answer arrives after a switch', async () => {
    const previous = Promise.withResolvers<Record<string, unknown>>()
    tenants.get.mockReturnValueOnce(previous.promise).mockResolvedValueOnce(tenant('owner', 'Second'))
    const { rerender } = render(<TeamPage />)
    auth.user = signIn(8)
    rerender(<TeamPage />)
    expect((await screen.findAllByText(/Second/)).length).toBeGreaterThan(0)
    await act(async () => previous.resolve(tenant('owner', 'First')))
    expect(screen.queryByText(/First/)).not.toBeInTheDocument()
  })

  it('never writes the invitation link, which holds the token, to the console', async () => {
    const methods = ['log', 'debug', 'info', 'warn', 'error'] as const
    const spies = methods.map((method) => vi.spyOn(console, method).mockImplementation(() => {}))
    tenants.sendInvitation.mockResolvedValue({ invitationLink: 'https://app.test/tenant/invite?token=secret' })
    render(<TeamPage />)
    fireEvent.change(await screen.findByLabelText('team.emailAddress'), { target: { value: 'new@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'team.sendInvite' }))

    await waitFor(() => expect(screen.getByLabelText('team.emailAddress')).toHaveValue(''))
    expect(tenants.sendInvitation).toHaveBeenCalledWith(7, { email: 'new@example.com', role: 'member' })
    const written = spies.flatMap((spy) => spy.mock.calls)
    spies.forEach((spy) => spy.mockRestore())
    expect(JSON.stringify(written)).not.toContain('secret')
  })

  it('locks the invitation fields while it is being sent', async () => {
    tenants.sendInvitation.mockReturnValue(new Promise(() => {}))
    render(<TeamPage />)
    fireEvent.change(await screen.findByLabelText('team.emailAddress'), { target: { value: 'new@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'team.sendInvite' }))

    expect(screen.getByLabelText('team.emailAddress')).toBeDisabled()
    expect(screen.getByRole('combobox', { name: 'team.role' })).toBeDisabled()
  })
})
