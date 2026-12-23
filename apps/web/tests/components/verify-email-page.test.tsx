import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import VerifyEmailPage from '@/app/(auth)/verify-email/page'
import { ApiError } from '@/lib/api'
import { getSafeRedirectPath } from '@/lib/safe-redirect'

interface AuthState {
  user: { id: number; email: string } | null
  isLoading: boolean
  logout: () => Promise<void>
  refreshUser: () => Promise<unknown>
}

const { auth, router, navigation, verifyEmail } = vi.hoisted(() => ({
  auth: { current: {} as AuthState },
  router: { replace: vi.fn() },
  navigation: { query: new URLSearchParams() },
  verifyEmail: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => router,
  useSearchParams: () => navigation.query,
}))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => auth.current,
}))

vi.mock('@/contexts/i18n-context', () => {
  const t = (key: string, values?: Record<string, string>): string =>
    values ? `${key} ${Object.values(values).join(' ')}` : key
  return { useI18n: () => ({ t }) }
})

vi.mock('@/lib/auth', () => ({ authApi: { verifyEmail } }))

const owner = { id: 7, email: 'owner@example.test' }
const invalidToken = new ApiError(400, 'InvalidToken', 'Invalid or expired verification token')

function setAuth(state: Partial<AuthState>): void {
  auth.current = {
    user: null,
    isLoading: false,
    logout: vi.fn(),
    refreshUser: vi.fn().mockResolvedValue(owner),
    ...state,
  }
}

/** The address that the page sent the visitor to */
function redirectedTo(): URL {
  expect(router.replace).toHaveBeenCalledTimes(1)
  return new URL(router.replace.mock.calls[0][0] as string, 'http://app.test')
}

describe('verify email page', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    router.replace.mockReset()
    verifyEmail.mockReset().mockResolvedValue(undefined)
    navigation.query = new URLSearchParams('token=secret-token')
  })

  it('waits until the session is known', () => {
    setAuth({ isLoading: true })

    render(<VerifyEmailPage />)

    expect(verifyEmail).not.toHaveBeenCalled()
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('asks a signed-out visitor to sign in, then verifies on return', async () => {
    setAuth({ user: null })
    const { unmount } = render(<VerifyEmailPage />)

    await waitFor(() => expect(router.replace).toHaveBeenCalled())
    const loginUrl = redirectedTo()
    expect(loginUrl.pathname).toBe('/login')
    expect(loginUrl.href).not.toContain('secret-token')
    expect(verifyEmail).not.toHaveBeenCalled()
    unmount()

    // The login page only follows this path if it is safe
    const returnTo = getSafeRedirectPath(loginUrl.searchParams.get('returnTo'), '/dashboard')
    expect(returnTo).toBe('/verify-email')
    navigation.query = new URLSearchParams()
    setAuth({ user: owner })
    render(<VerifyEmailPage />)

    expect(await screen.findByText('auth.verify.successTitle')).toBeInTheDocument()
    expect(verifyEmail).toHaveBeenCalledExactlyOnceWith('secret-token')
    expect(window.sessionStorage).toHaveLength(0)
  })

  it('verifies a signed-in visitor at once and refreshes the user', async () => {
    setAuth({ user: owner })

    render(<VerifyEmailPage />)

    expect(await screen.findByText('auth.verify.successTitle')).toBeInTheDocument()
    expect(verifyEmail).toHaveBeenCalledTimes(1)
    expect(auth.current.refreshUser).toHaveBeenCalled()
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('names the signed-in account when the link is not for it, and offers to switch', async () => {
    verifyEmail.mockRejectedValue(invalidToken)
    const logout = vi.fn().mockResolvedValue(undefined)
    setAuth({ user: { id: 8, email: 'other@example.test' }, logout })
    const { rerender } = render(<VerifyEmailPage />)

    expect(
      await screen.findByText('auth.verify.refusedMessage other@example.test')
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'auth.verify.signOut' }))
    await waitFor(() => expect(logout).toHaveBeenCalledTimes(1))

    // Signed out, the visitor goes to the login page and the token is kept for the return
    setAuth({ user: null })
    rerender(<VerifyEmailPage />)
    await waitFor(() => expect(router.replace).toHaveBeenCalled())
    expect(redirectedTo().pathname).toBe('/login')
    expect(Object.values({ ...window.sessionStorage })).toEqual(['secret-token'])
  })

  it('reports a failed sign-out', async () => {
    verifyEmail.mockRejectedValue(invalidToken)
    setAuth({ user: owner, logout: vi.fn().mockRejectedValue(new Error('offline')) })
    render(<VerifyEmailPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'auth.verify.signOut' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('common.unexpectedError')
  })

  it('does not blame the account when the server fails', async () => {
    verifyEmail.mockRejectedValue(new ApiError(500, 'InternalServerError', 'Try later'))
    setAuth({ user: owner })

    render(<VerifyEmailPage />)

    expect(await screen.findByText('Try later')).toBeInTheDocument()
    expect(screen.queryByText(/refusedMessage/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'auth.verify.signOut' })).not.toBeInTheDocument()
  })

  it('forgets the kept token when the server fails', async () => {
    window.sessionStorage.setItem('pending-email-verification', 'secret-token')
    navigation.query = new URLSearchParams()
    verifyEmail.mockRejectedValue(new ApiError(500, 'InternalServerError', 'Try later'))
    setAuth({ user: owner })

    render(<VerifyEmailPage />)

    expect(await screen.findByText('Try later')).toBeInTheDocument()
    expect(verifyEmail).toHaveBeenCalledExactlyOnceWith('secret-token')
    expect(window.sessionStorage).toHaveLength(0)
  })

  it('asks to sign in again when the session ended in the meantime', async () => {
    verifyEmail.mockRejectedValue(new ApiError(401, 'Unauthorized', 'Unauthorized access'))
    const refreshUser = vi.fn().mockResolvedValue(null)
    setAuth({ user: owner, refreshUser })
    const { rerender } = render(<VerifyEmailPage />)
    await waitFor(() => expect(refreshUser).toHaveBeenCalled())

    setAuth({ user: null })
    rerender(<VerifyEmailPage />)

    await waitFor(() => expect(router.replace).toHaveBeenCalled())
    expect(redirectedTo().pathname).toBe('/login')
  })

  it('reports a link without a token', () => {
    navigation.query = new URLSearchParams()
    setAuth({ user: owner })

    render(<VerifyEmailPage />)

    expect(screen.getByText('auth.verify.invalidLinkTitle')).toBeInTheDocument()
    expect(verifyEmail).not.toHaveBeenCalled()
  })
})
