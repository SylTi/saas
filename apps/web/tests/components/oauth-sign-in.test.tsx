import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import LoginPage from '@/app/(auth)/login/page'
import RegisterPage from '@/app/(auth)/register/page'
import { OAuthProvidersProvider } from '@/contexts/oauth-providers-context'
import type { OAuthProvider } from '@/lib/auth'

const { getRedirectUrl, query } = vi.hoisted(() => ({
  getRedirectUrl: vi.fn(),
  query: new URLSearchParams(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => query,
}))
vi.mock('@/contexts/auth-context', () => ({ useAuth: () => ({ isAuthenticated: false }) }))
vi.mock('@/contexts/i18n-context', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('@/lib/auth', () => ({ authApi: {}, mfaApi: {}, oauthApi: { getRedirectUrl } }))

const invitation = '/tenant/invite?token=sample'

describe.each([
  ['login', LoginPage, '/dashboard'],
  ['register', RegisterPage, undefined],
])('provider buttons of the %s page', (_, Page, defaultTarget) => {
  function renderPage(providers: OAuthProvider[] = ['google', 'github']): () => void {
    return render(
      <OAuthProvidersProvider providers={providers}>
        <Page />
      </OAuthProvidersProvider>
    ).unmount
  }

  beforeEach(() => {
    query.delete('returnTo')
    getRedirectUrl.mockReset().mockReturnValue('#provider')
  })

  it.each([
    ['Google', 'google'],
    ['GitHub', 'github'],
  ])('sends %s sign-ins back to the page that asked for them', (name, provider) => {
    const unmount = renderPage()
    fireEvent.click(screen.getByRole('button', { name }))
    expect(getRedirectUrl).toHaveBeenLastCalledWith(provider, defaultTarget)
    expect(window.location.hash).toBe('#provider')
    unmount()

    query.set('returnTo', invitation)
    renderPage()
    fireEvent.click(screen.getByRole('button', { name }))
    expect(getRedirectUrl).toHaveBeenLastCalledWith(provider, invitation)
  })

  it('shows only the enabled providers', () => {
    renderPage(['google'])
    expect(screen.getByRole('button', { name: 'Google' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'GitHub' })).not.toBeInTheDocument()
    expect(screen.getByText('auth.login.orContinueWith')).toBeInTheDocument()
  })

  it('shows neither buttons nor separator without an enabled provider', () => {
    renderPage([])
    expect(screen.queryByRole('button', { name: 'Google' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'GitHub' })).not.toBeInTheDocument()
    expect(screen.queryByText('auth.login.orContinueWith')).not.toBeInTheDocument()
  })
})
