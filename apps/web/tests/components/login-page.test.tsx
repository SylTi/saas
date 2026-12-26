import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import LoginPage from '@/app/(auth)/login/page'
import { OAuthProvidersProvider } from '@/contexts/oauth-providers-context'
import { ApiError } from '@/lib/api'
import { oauthApi } from '@/lib/auth'
import { HomePathProvider } from '@/contexts/home-path-context'

const { auth, router, query, apiPost } = vi.hoisted(() => ({
  apiPost: vi.fn(),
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

vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  oauthApi: { getRedirectUrl: vi.fn() },
}))

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { post: apiPost },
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
    query.delete('error')
    query.delete('error_description')
    query.delete('mfaRequired')
    apiPost.mockReset()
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

    expect(await screen.findByText('validation.mfaOrBackupCode')).toBeInTheDocument()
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

  it('sends a signed-in user to the home path of the design', async () => {
    query.set('callbackUrl', '/\t/evil.com')
    auth.login.mockResolvedValueOnce({})

    render(
      <HomePathProvider value="/app">
        <LoginPage />
      </HomePathProvider>
    )
    submitCredentials()

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/app'))
  })

  it('keeps an internal target after a password login', async () => {
    query.set('returnTo', '/tenant/invite?token=abc')
    auth.login.mockResolvedValueOnce({})

    render(<LoginPage />)
    submitCredentials()

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/tenant/invite?token=abc'))
  })

  it('reports a failed provider sign-in without showing text from the URL', () => {
    query.set('error', 'injected-code')
    query.set('error_description', 'injected-description')

    render(<LoginPage />)

    expect(screen.getByText('auth.oauth.refreshError')).toBeInTheDocument()
    expect(screen.queryByText(/injected/)).not.toBeInTheDocument()
  })

  it('starts the next provider sign-in with the target of the failed one', () => {
    query.set('error', 'access_denied')
    query.set('callbackUrl', '/apps/notes')

    render(
      <OAuthProvidersProvider providers={['google', 'github']}>
        <LoginPage />
      </OAuthProvidersProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'GitHub' }))

    expect(oauthApi.getRedirectUrl).toHaveBeenCalledWith('github', '/apps/notes')
  })

  it.each([
    [null, '/login'],
    ['/apps/notes', '/login?returnTo=%2Fapps%2Fnotes'],
    ['/\t/evil.com', '/login'],
  ])('leaves the second factor step with the target %j', (callbackUrl, loginUrl) => {
    query.set('mfaRequired', 'true')
    if (callbackUrl) query.set('callbackUrl', callbackUrl)

    render(<LoginPage />)

    expect(screen.getByRole('link', { name: 'auth.oauth.backToLogin' })).toHaveAttribute(
      'href',
      loginUrl
    )
  })

  it('completes a provider sign-in with the second factor only', async () => {
    query.set('mfaRequired', 'true')
    query.set('callbackUrl', '/apps/notes')
    apiPost.mockResolvedValueOnce({})

    render(<LoginPage />)
    expect(screen.queryByLabelText('auth.login.passwordLabel')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('auth.login.mfaLabel'), {
      target: { value: '123456' },
    })
    submit()

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/apps/notes'))
    expect(apiPost).toHaveBeenCalledWith('/api/v1/auth/mfa/challenge', { code: '123456' })
    expect(auth.login).not.toHaveBeenCalled()
  })

  it('stays on the second factor step when the code is refused', async () => {
    query.set('mfaRequired', 'true')
    apiPost.mockRejectedValueOnce(new ApiError(401, 'InvalidMfaCode', 'Invalid MFA code'))

    render(<LoginPage />)
    fireEvent.change(screen.getByLabelText('auth.login.mfaLabel'), {
      target: { value: '123456' },
    })
    submit()

    expect(await screen.findByText('Invalid MFA code')).toBeInTheDocument()
    expect(router.replace).not.toHaveBeenCalled()
  })
})
