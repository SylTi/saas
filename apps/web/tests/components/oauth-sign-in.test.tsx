import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import LoginPage from '@/app/(auth)/login/page'
import RegisterPage from '@/app/(auth)/register/page'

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
  beforeEach(() => {
    query.delete('returnTo')
    getRedirectUrl.mockReset().mockReturnValue('#provider')
  })

  it.each([
    ['Google', 'google'],
    ['GitHub', 'github'],
  ])('sends %s sign-ins back to the page that asked for them', (name, provider) => {
    const { unmount } = render(<Page />)
    fireEvent.click(screen.getByRole('button', { name }))
    expect(getRedirectUrl).toHaveBeenLastCalledWith(provider, defaultTarget)
    expect(window.location.hash).toBe('#provider')
    unmount()

    query.set('returnTo', invitation)
    render(<Page />)
    fireEvent.click(screen.getByRole('button', { name }))
    expect(getRedirectUrl).toHaveBeenLastCalledWith(provider, invitation)
  })
})
