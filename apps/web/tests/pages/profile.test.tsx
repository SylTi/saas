import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ProfileLayout from '@/app/profile/layout'
import ProfilePage from '@/app/profile/page'
import SettingsPage from '@/app/profile/settings/page'
import { OAuthProvidersProvider } from '@/contexts/oauth-providers-context'
import { ApiError } from '@/lib/api'

const { auth, authApi, oauthApi, router, toast, i18n } = vi.hoisted(() => ({
  auth: { user: null as Record<string, unknown> | null, isLoading: false, refreshUser: vi.fn() },
  authApi: { updateProfile: vi.fn(), resendVerification: vi.fn(), getLoginHistory: vi.fn() },
  oauthApi: { getAccounts: vi.fn(), unlink: vi.fn(), getLinkUrl: vi.fn() },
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
vi.mock('@/contexts/i18n-context', () => ({
  useI18n: () => i18n,
  useLocale: () => ({ locale: 'en', setLocale: vi.fn() }),
}))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/lib/auth', () => ({ authApi, oauthApi }))

function account(): Record<string, unknown> {
  return { id: 1, email: 'me@example.com', fullName: 'Me', avatarUrl: null }
}

beforeEach(() => {
  vi.clearAllMocks()
  auth.user = account()
})

describe('profile page', () => {
  async function clearName(): Promise<void> {
    render(<ProfilePage />)
    fireEvent.change(screen.getByDisplayValue('Me'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'profile.saveChanges' }))
    await waitFor(() =>
      expect(authApi.updateProfile).toHaveBeenCalledWith({ fullName: '', avatarUrl: null })
    )
  }

  it('reports success when the name was cleared', async () => {
    authApi.updateProfile.mockResolvedValue({ ...account(), fullName: null })
    await clearName()
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('profile.updateSuccess'))
  })

  it('does not report success when the API kept the name', async () => {
    authApi.updateProfile.mockResolvedValue(account())
    await clearName()
    expect(await screen.findByText('profile.nameNotCleared')).toBeInTheDocument()
    expect(toast.success).not.toHaveBeenCalled()
  })
})

describe('verification email', () => {
  const name = 'profile.resendVerification'

  async function resend(): Promise<void> {
    auth.user = { ...account(), emailVerified: false }
    render(<ProfilePage />)
    fireEvent.click(screen.getByRole('button', { name }))
    await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled())
  }

  it('is not offered to a verified user', () => {
    auth.user = { ...account(), emailVerified: true }
    render(<ProfilePage />)
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
  })

  it('is not offered to an account that no email reaches', () => {
    auth.user = { ...account(), emailVerified: false, hasPlaceholderEmail: true }
    render(<ProfilePage />)
    expect(screen.getByText('profile.emailNotVerified')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
  })

  it('is sent once per click, without saving the profile', async () => {
    let finish = (): void => {}
    authApi.resendVerification.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)))
    auth.user = { ...account(), emailVerified: false }
    render(<ProfilePage />)
    fireEvent.click(screen.getByRole('button', { name }))
    expect(screen.getByRole('button', { name })).toBeDisabled()
    expect(toast.success).not.toHaveBeenCalled()

    finish()
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledExactlyOnceWith('profile.verificationSent')
    )
    expect(screen.getByRole('button', { name })).toBeEnabled()
    expect(authApi.resendVerification).toHaveBeenCalledTimes(1)
    expect(authApi.updateProfile).not.toHaveBeenCalled()
  })

  it.each([
    ['the limit', new ApiError(429, 'UnknownError', 'An error occurred'), 'profile.verificationLimit'],
    ['a mail that was not sent', new ApiError(503, 'MailNotSent', 'Try again'), 'Try again'],
    ['a lost connection', new TypeError('Failed to fetch'), 'profile.verificationError'],
  ])('reports %s', async (_, failure, message) => {
    authApi.resendVerification.mockRejectedValue(failure)
    await resend()
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(message)
    expect(toast.success).not.toHaveBeenCalled()
  })
})

describe('profile layout', () => {
  it('translates the navigation', () => {
    render(<ProfileLayout>content</ProfileLayout>)
    for (const name of ['user.profile', 'user.security', 'user.settings']) {
      expect(screen.getByRole('link', { name })).toBeInTheDocument()
    }
  })
})

describe('settings page', () => {
  beforeEach(() => {
    authApi.getLoginHistory.mockReset().mockResolvedValue([])
    oauthApi.getAccounts
      .mockReset()
      .mockResolvedValue([{ id: 3, provider: 'google', email: 'me@gmail.test' }])
    oauthApi.unlink.mockReset().mockResolvedValue(undefined)
  })

  it('asks before it unlinks an account', async () => {
    render(<SettingsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'settings.unlink' }))
    expect(screen.getByRole('alertdialog', { name: 'settings.unlinkTitle(Google)' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
    expect(oauthApi.unlink).not.toHaveBeenCalled()

    fireEvent.click(await screen.findByRole('button', { name: 'settings.unlink' }))
    oauthApi.getAccounts.mockResolvedValue([])
    fireEvent.click(screen.getByRole('button', { name: 'settings.unlink' }))
    await waitFor(() => expect(oauthApi.unlink).toHaveBeenCalledWith('google'))
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'settings.unlink' })).not.toBeInTheDocument()
    )
  })

  it('shows why an account could not be unlinked', async () => {
    oauthApi.unlink.mockRejectedValue(new ApiError(400, 'Error', 'Set a password first'))
    render(<SettingsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'settings.unlink' }))
    fireEvent.click(screen.getByRole('button', { name: 'settings.unlink' }))
    expect(await screen.findByText('Set a password first')).toBeInTheDocument()
  })

  it('loads once while the account is refreshed in the background', async () => {
    const { rerender } = render(<SettingsPage />)
    await screen.findByText('me@gmail.test')
    auth.user = account()
    rerender(<SettingsPage />)
    expect(screen.getByText('me@gmail.test')).toBeInTheDocument()
    expect(oauthApi.getAccounts).toHaveBeenCalledTimes(1)
  })

  function renderWithProviders(providers: Array<'google' | 'github'>): void {
    render(
      <OAuthProvidersProvider providers={providers}>
        <SettingsPage />
      </OAuthProvidersProvider>
    )
  }

  it('offers to link the enabled providers that are not linked yet', async () => {
    oauthApi.getLinkUrl.mockReturnValue('#link')
    renderWithProviders(['google', 'github'])
    await screen.findByText('me@gmail.test')
    expect(screen.getAllByRole('button', { name: 'settings.unlink' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'settings.link' }))
    expect(oauthApi.getLinkUrl).toHaveBeenCalledWith('github')
  })

  it('lists no provider the server did not enable', async () => {
    renderWithProviders(['google'])
    await screen.findByText('me@gmail.test')
    expect(screen.queryByText('GitHub')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'settings.link' })).not.toBeInTheDocument()
  })

  it('still unlinks a provider that was disabled after it was linked', async () => {
    oauthApi.getAccounts.mockResolvedValue([{ id: 4, provider: 'github', email: 'me@github.test' }])
    renderWithProviders(['google'])
    await screen.findByText('me@github.test')
    expect(screen.getByRole('button', { name: 'settings.link' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'settings.unlink' }))
    fireEvent.click(screen.getByRole('button', { name: 'settings.unlink' }))
    await waitFor(() => expect(oauthApi.unlink).toHaveBeenCalledWith('github'))
  })

  it('hides linked accounts when no provider is enabled or linked', async () => {
    oauthApi.getAccounts.mockResolvedValue([])
    renderWithProviders([])
    expect(await screen.findByText('settings.noLoginHistory')).toBeInTheDocument()
    expect(screen.queryByText('settings.linkedAccountsTitle')).not.toBeInTheDocument()
  })

  it('offers a retry instead of empty lists when it cannot load', async () => {
    oauthApi.getAccounts.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    render(<SettingsPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('settings.loadError')
    expect(screen.queryByText('settings.noLoginHistory')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'common.tryAgain' }))
    expect(await screen.findByText('me@gmail.test')).toBeInTheDocument()
  })
})
