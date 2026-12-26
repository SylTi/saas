import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import OAuthCallbackPage from '@/app/auth/callback/page'
import { HomePathProvider } from '@/contexts/home-path-context'

const { logout, refreshUser, router, navigation } = vi.hoisted(() => ({
  logout: vi.fn(),
  refreshUser: vi.fn(),
  router: { push: vi.fn() },
  navigation: { query: new URLSearchParams() },
}))

vi.mock('next/navigation', () => ({
  useRouter: () => router,
  useSearchParams: () => navigation.query,
}))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ logout, refreshUser }),
}))

vi.mock('@/contexts/i18n-context', () => {
  const t = (key: string): string => key
  return { useI18n: () => ({ t }) }
})

describe('OAuth callback redirect', () => {
  beforeEach(() => {
    refreshUser.mockReset().mockResolvedValue({ id: 1 })
    logout.mockReset().mockResolvedValue(undefined)
    router.push.mockReset()
  })

  it.each([
    ['success=true&callbackUrl=/%09/evil.com', '/dashboard'],
    ['success=true&isNewUser=true&callbackUrl=/%09/evil.com', '/profile'],
    ['success=true&callbackUrl=%2Fapps%2Fnotes%3Fid%3D1', '/apps/notes?id=1'],
  ])('%s redirects to %s', async (search, destination) => {
    navigation.query = new URLSearchParams(search)

    render(<OAuthCallbackPage />)

    await waitFor(() => expect(router.push).toHaveBeenCalledWith(destination))
    expect(router.push).toHaveBeenCalledTimes(1)
  })

  it('sends a returning user to the home path of the design', async () => {
    navigation.query = new URLSearchParams('success=true')

    render(
      <HomePathProvider value="/app">
        <OAuthCallbackPage />
      </HomePathProvider>
    )

    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/app'))
  })

  it('reports a failure without showing text from the URL', () => {
    navigation.query = new URLSearchParams('error=injected-text')

    render(<OAuthCallbackPage />)

    expect(screen.getByText('auth.oauth.refreshError')).toBeInTheDocument()
    expect(screen.queryByText(/injected/)).not.toBeInTheDocument()
    expect(refreshUser).not.toHaveBeenCalled()
  })

  it('explains that linking needs a recent sign-in and signs out to get one', async () => {
    navigation.query = new URLSearchParams('error=recent_sign_in_required')

    render(<OAuthCallbackPage />)

    expect(screen.getByText('auth.oauth.recentSignInRequired')).toBeInTheDocument()
    expect(logout).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'auth.oauth.signInAgain' }))

    await waitFor(() =>
      expect(router.push).toHaveBeenCalledExactlyOnceWith('/login?returnTo=%2Fprofile%2Fsettings')
    )
    expect(logout).toHaveBeenCalledOnce()
  })

  it('stays on the page when the sign-out fails', async () => {
    navigation.query = new URLSearchParams('error=recent_sign_in_required')
    logout.mockRejectedValue(new Error('offline'))

    render(<OAuthCallbackPage />)
    fireEvent.click(screen.getByRole('button', { name: 'auth.oauth.signInAgain' }))

    expect(await screen.findByText('common.unexpectedError')).toBeInTheDocument()
    expect(router.push).not.toHaveBeenCalled()
  })

  it('reports a session that could not be loaded instead of redirecting', async () => {
    navigation.query = new URLSearchParams('success=true')
    refreshUser.mockResolvedValue(null)

    render(<OAuthCallbackPage />)

    expect(await screen.findByText('auth.oauth.refreshError')).toBeInTheDocument()
    expect(router.push).not.toHaveBeenCalled()
  })

  it.each([
    ['', '/login'],
    ['&callbackUrl=%2Fapps%2Fnotes%3Fid%3D1', '/login?returnTo=%2Fapps%2Fnotes%3Fid%3D1'],
    ['&callbackUrl=/%09/evil.com', '/login?returnTo=%2Fdashboard'],
  ])('goes back to the login page with the target of "%s"', async (target, loginUrl) => {
    navigation.query = new URLSearchParams(`success=true${target}`)
    refreshUser.mockResolvedValue(null)

    render(<OAuthCallbackPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'auth.oauth.backToLogin' }))

    expect(router.push).toHaveBeenCalledExactlyOnceWith(loginUrl)
  })
})
