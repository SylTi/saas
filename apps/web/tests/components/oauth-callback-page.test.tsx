import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import OAuthCallbackPage from '@/app/auth/callback/page'

const { refreshUser, router, navigation } = vi.hoisted(() => ({
  refreshUser: vi.fn(),
  router: { push: vi.fn() },
  navigation: { query: new URLSearchParams() },
}))

vi.mock('next/navigation', () => ({
  useRouter: () => router,
  useSearchParams: () => navigation.query,
}))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ refreshUser }),
}))

vi.mock('@/contexts/i18n-context', () => {
  const t = (key: string): string => key
  return { useI18n: () => ({ t }) }
})

describe('OAuth callback redirect', () => {
  beforeEach(() => {
    refreshUser.mockReset().mockResolvedValue({ id: 1 })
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

  it('reports a failure without showing text from the URL', () => {
    navigation.query = new URLSearchParams('error=injected-text')

    render(<OAuthCallbackPage />)

    expect(screen.getByText('auth.oauth.refreshError')).toBeInTheDocument()
    expect(screen.queryByText(/injected/)).not.toBeInTheDocument()
    expect(refreshUser).not.toHaveBeenCalled()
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
