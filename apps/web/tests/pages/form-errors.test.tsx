import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import ForgotPasswordPage from '@/app/(auth)/forgot-password/page'
import RegisterPage from '@/app/(auth)/register/page'
import ResetPasswordPage from '@/app/(auth)/reset-password/page'
import SecurityPage from '@/app/profile/security/page'
import TenantInvitePage from '@/app/tenant/invite/page'
import NewTenantPage from '@/app/tenant/new/page'
import { ApiError } from '@/lib/api'

const { auth, authApi, i18n, invitations, mfaApi, router, tenants, toast } = vi.hoisted(() => ({
  auth: { user: { id: 1 }, isAuthenticated: false, isLoading: false, refreshUser: vi.fn(), logout: vi.fn() },
  authApi: { register: vi.fn(), forgotPassword: vi.fn(), resetPassword: vi.fn(), changePassword: vi.fn() },
  i18n: { t: (key: string): string => key },
  invitations: { getByToken: vi.fn(), accept: vi.fn(), decline: vi.fn() },
  mfaApi: { status: vi.fn(), setup: vi.fn(), enable: vi.fn(), disable: vi.fn() },
  router: { push: vi.fn(), back: vi.fn() },
  tenants: { create: vi.fn(), switch: vi.fn() },
  toast: { error: vi.fn(), success: vi.fn() },
}))

vi.mock('next/navigation', () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams({ token: 'sample-token' }),
}))
vi.mock('@/contexts/auth-context', () => ({ useAuth: () => auth }))
vi.mock('@/contexts/i18n-context', () => ({ useI18n: () => i18n }))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/lib/auth', () => ({ authApi, mfaApi, oauthApi: { getRedirectUrl: vi.fn() } }))
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  invitationsApi: invitations,
  tenantsApi: tenants,
}))

const press = async (name: string): Promise<boolean> =>
  fireEvent.click(await screen.findByRole('button', { name }))

function fill(values: Record<string, string>): void {
  for (const [label, value] of Object.entries(values)) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
  }
}

const PASSWORD = 'Sample-password-1'

const forms: [string, () => React.ReactElement, Mock, string, () => Promise<unknown>][] = [
  ['register', RegisterPage, authApi.register, 'common.unexpectedError', () => {
    fill({
      'auth.register.emailLabel': 'new@example.test',
      'auth.register.passwordLabel': PASSWORD,
      'auth.register.confirmPasswordLabel': PASSWORD,
    })
    return press('auth.register.createAccountButton')
  }],
  ['forgot password', ForgotPasswordPage, authApi.forgotPassword, 'common.unexpectedError', () => {
    fill({ 'auth.login.emailLabel': 'me@example.test' })
    return press('auth.forgot.sendResetLink')
  }],
  ['reset password', ResetPasswordPage, authApi.resetPassword, 'common.unexpectedError', () => {
    fill({ 'auth.reset.newPassword': PASSWORD, 'auth.reset.confirmNewPassword': PASSWORD })
    return press('auth.reset.resetButton')
  }],
  ['change password', SecurityPage, authApi.changePassword, 'security.failedChangePassword', () => {
    fill({
      'security.currentPassword': PASSWORD,
      'security.newPassword': PASSWORD,
      'security.confirmNewPassword': PASSWORD,
    })
    return press('security.changePassword')
  }],
  ['MFA setup', SecurityPage, mfaApi.setup, 'security.failedStartMfaSetup', () => press('security.setup2fa')],
  ['MFA enable', SecurityPage, mfaApi.enable, 'security.failedEnableMfa', async () => {
    await press('security.setup2fa')
    await screen.findByLabelText('security.step3Label')
    fill({ 'security.step3Label': '123456' })
    return press('security.enable2fa')
  }],
  ['MFA disable', SecurityPage, mfaApi.disable, 'security.failedDisableMfa', async () => {
    await press('security.disable2fa')
    fill({ 'security.disableCodeLabel': '123456' })
    return press('security.disable')
  }],
  ['accept invitation', TenantInvitePage, invitations.accept, 'tenantInvite.acceptError', () =>
    press('tenantInvite.acceptInvitation')],
  ['decline invitation', TenantInvitePage, invitations.decline, 'tenantInvite.declineError', () =>
    press('tenantInvite.decline')],
]

const failures: [string, Error, string | null][] = [
  ['the message of the API', new ApiError(422, 'Error', 'Refused by the API'), 'Refused by the API'],
  ['its own message without an answer', new TypeError('Failed to fetch'), null],
]

describe('messages after a failed request', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    auth.isAuthenticated = false
    mfaApi.setup.mockResolvedValue({ qrCode: 'data:image/png;base64,AAAA', backupCodes: ['A'] })
    invitations.getByToken.mockResolvedValue({ tenant: { name: 'Acme' }, role: 'member' })
  })

  describe.each(forms)('%s', (name, Page, request, fallback, submit) => {
    it.each(failures)('shows %s in the page', async (_, failure, message) => {
      auth.isAuthenticated = Page === TenantInvitePage
      mfaApi.status.mockResolvedValue({ mfaEnabled: name === 'MFA disable', backupCodesRemaining: 0 })
      request.mockRejectedValue(failure)
      render(<Page />)
      await submit()

      expect(await screen.findByText(message ?? fallback)).toBeInTheDocument()
      expect(toast.error).not.toHaveBeenCalled()
    })
  })

  it.each(failures)('new team shows %s in a toast', async (_, failure, message) => {
    tenants.create.mockRejectedValue(failure)
    render(<NewTenantPage />)
    fill({ 'tenantNew.teamName': 'Acme' })
    await press('tenantNew.createTeam')

    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(message ?? 'tenantNew.teamCreateError')
    )
    expect(router.push).not.toHaveBeenCalled()
  })

  it('tells an account without a password that a link to set one was sent', async () => {
    mfaApi.status.mockResolvedValue({ mfaEnabled: false, backupCodesRemaining: 0 })
    authApi.changePassword.mockRejectedValue(new ApiError(409, 'PasswordNotSet', 'No password yet'))
    render(<SecurityPage />)
    fill({
      'security.currentPassword': PASSWORD,
      'security.newPassword': PASSWORD,
      'security.confirmNewPassword': PASSWORD,
    })
    await press('security.changePassword')

    expect(await screen.findByText('security.passwordLinkSent')).toBeInTheDocument()
    expect(screen.queryByText('No password yet')).not.toBeInTheDocument()
    expect(screen.getByLabelText('security.newPassword')).toHaveValue('')
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('asks for a code when the first password needs the second factor', async () => {
    mfaApi.status.mockResolvedValue({ mfaEnabled: true, backupCodesRemaining: 5 })
    authApi.changePassword.mockRejectedValueOnce(new ApiError(400, 'InvalidCode', 'Enter a code'))
    render(<SecurityPage />)
    expect(screen.queryByLabelText('security.passwordCodeLabel')).not.toBeInTheDocument()
    const passwords = {
      'security.currentPassword': PASSWORD,
      'security.newPassword': PASSWORD,
      'security.confirmNewPassword': PASSWORD,
    }
    fill(passwords)
    await press('security.changePassword')

    expect(await screen.findByText('Enter a code')).toBeInTheDocument()
    fill({ 'security.passwordCodeLabel': '123456' })
    await press('security.changePassword')

    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledOnce())
    expect(authApi.changePassword).toHaveBeenLastCalledWith({
      currentPassword: PASSWORD,
      newPassword: PASSWORD,
      newPasswordConfirmation: PASSWORD,
      mfaCode: '123456',
    })
    expect(screen.queryByLabelText('security.passwordCodeLabel')).not.toBeInTheDocument()
  })
})

describe('invitation answer', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    auth.isAuthenticated = true
    invitations.getByToken.mockResolvedValue({ tenant: { name: 'Acme' }, role: 'member' })
  })

  it('takes one answer at a time', async () => {
    invitations.decline.mockReturnValue(new Promise(() => {}))
    render(<TenantInvitePage />)
    await press('tenantInvite.decline')

    expect(screen.getByRole('button', { name: 'tenantInvite.decline' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'tenantInvite.acceptInvitation' })).toBeDisabled()
  })
})
