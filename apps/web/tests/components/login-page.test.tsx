import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import LoginPage from '@/app/(auth)/login/page'

const { auth, router, query } = vi.hoisted(() => ({
  auth: {
    login: vi.fn(),
    refreshUser: vi.fn(),
    isAuthenticated: false,
    isLoading: false,
  },
  router: { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() },
  query: new URLSearchParams(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => router,
  useSearchParams: () => query,
}))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => auth,
}))

vi.mock('@/contexts/i18n-context', () => {
  const t = (key: string): string => key
  return { useI18n: () => ({ t }) }
})

vi.mock('@/lib/auth', () => ({
  oauthApi: { getRedirectUrl: vi.fn() },
}))

function submit(): void {
  fireEvent.click(screen.getByRole('button', { name: 'auth.login.signInButton' }))
}

function submitCredentials(): void {
  fireEvent.change(screen.getByLabelText('auth.login.emailLabel'), {
    target: { value: 'user@example.test' },
  })
  fireEvent.change(screen.getByLabelText('auth.login.passwordLabel'), {
    target: { value: 'sample-password' },
  })
  submit()
}

describe('login page', () => {
  beforeEach(() => {
    query.delete('callbackUrl')
    query.delete('returnTo')
    auth.isAuthenticated = false
    auth.login.mockReset()
    auth.refreshUser.mockReset().mockResolvedValue({ id: 1 })
    router.push.mockReset()
    router.replace.mockReset()
  })

  it.each(['ACDEF-GHJKM', '123456'])('signs in with the MFA code %s', async (code) => {
    auth.login.mockResolvedValueOnce({ requiresMfa: true }).mockResolvedValueOnce({})

    render(<LoginPage />)
    submitCredentials()

    const input = await screen.findByLabelText('auth.login.mfaLabel')
    expect(input).toHaveAttribute('maxlength', '11')
    expect(input).not.toHaveAttribute('pattern')
    expect(input).not.toHaveAttribute('inputmode')

    fireEvent.change(input, { target: { value: code } })
    submit()

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/dashboard'))
    expect(auth.login).toHaveBeenLastCalledWith('user@example.test', 'sample-password', code)
  })

  it('does not submit a malformed MFA code', async () => {
    auth.login.mockResolvedValueOnce({ requiresMfa: true })

    render(<LoginPage />)
    submitCredentials()
    fireEvent.change(await screen.findByLabelText('auth.login.mfaLabel'), {
      target: { value: 'ACDEF' },
    })
    submit()

    expect(await screen.findByText('Enter a 6-digit code or a backup code')).toBeInTheDocument()
    expect(auth.login).toHaveBeenCalledTimes(1)
  })

  it.each(['callbackUrl', 'returnTo'])(
    'sends a signed-in user to the dashboard when %s hides another origin behind a tab',
    async (param) => {
      query.set(param, '/\t/evil.com')
      auth.isAuthenticated = true

      render(<LoginPage />)

      await waitFor(() => expect(router.push).toHaveBeenCalledWith('/dashboard'))
      expect(router.push).toHaveBeenCalledTimes(1)
    }
  )

  it('ignores an external target after a password login', async () => {
    query.set('callbackUrl', '/\n/evil.com')
    auth.login.mockResolvedValueOnce({})

    render(<LoginPage />)
    submitCredentials()

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/dashboard'))
  })

  it('keeps an internal target after a password login', async () => {
    query.set('returnTo', '/tenant/invite?token=abc')
    auth.login.mockResolvedValueOnce({})

    render(<LoginPage />)
    submitCredentials()

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/tenant/invite?token=abc'))
  })
})
