import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import RegisterPage from '@/app/(auth)/register/page'

const { register, push, query } = vi.hoisted(() => ({
  register: vi.fn(),
  push: vi.fn(),
  query: new URLSearchParams(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => query,
}))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ isAuthenticated: false, isLoading: false }),
}))

vi.mock('@/contexts/i18n-context', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

vi.mock('@/lib/auth', () => ({
  authApi: { register },
  oauthApi: { getRedirectUrl: vi.fn() },
}))

const token = 'ab'.repeat(32)
const invitation = `/tenant/invite?token=${token}`

function submitRegistration(): void {
  fireEvent.change(screen.getByLabelText('auth.register.emailLabel'), {
    target: { value: 'invitee@example.test' },
  })
  fireEvent.change(screen.getByLabelText('auth.register.passwordLabel'), {
    target: { value: 'sample-password' },
  })
  fireEvent.change(screen.getByLabelText('auth.register.confirmPasswordLabel'), {
    target: { value: 'sample-password' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'auth.register.createAccountButton' }))
}

describe('workspace invitation registration', () => {
  beforeEach(() => {
    query.delete('returnTo')
    register.mockReset()
    push.mockReset()
  })

  it('passes the invitation to signup and uses plain login once the API joins the workspace', async () => {
    query.set('returnTo', invitation)
    register.mockResolvedValue({ joinedTenant: { id: 42, name: 'Example Workspace' } })

    render(<RegisterPage />)
    const login = screen.getByRole('link', { name: 'auth.register.signInLink' })
    expect(new URL(login.getAttribute('href')!, 'https://app.example.test').searchParams.get('returnTo')).toBe(invitation)
    submitRegistration()

    await screen.findByText('auth.register.checkEmailTitle')
    expect(register).toHaveBeenCalledWith(expect.objectContaining({ invitationToken: token }))
    fireEvent.click(screen.getByRole('button', { name: 'common.goToLogin' }))
    expect(push).toHaveBeenCalledWith('/login')
  })

  it('preserves the pending invitation on the generic signup response', async () => {
    query.set('returnTo', invitation)
    register.mockResolvedValue(undefined)

    render(<RegisterPage />)
    submitRegistration()
    fireEvent.click(await screen.findByRole('button', { name: 'common.goToLogin' }))

    const destination = new URL(push.mock.lastCall?.[0], 'https://app.example.test')
    expect(destination.pathname).toBe('/login')
    expect(destination.searchParams.get('returnTo')).toBe(invitation)
  })

  it('omits invitation data for an external continuation', async () => {
    query.set('returnTo', `https://outside.example/tenant/invite?token=${token}`)
    register.mockResolvedValue(undefined)

    render(<RegisterPage />)
    submitRegistration()

    await screen.findByText('auth.register.checkEmailTitle')
    expect(register.mock.lastCall?.[0].invitationToken).toBeUndefined()
    fireEvent.click(screen.getByRole('button', { name: 'common.goToLogin' }))
    expect(push).toHaveBeenCalledWith('/login')
  })
})
