import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SecurityPage from '@/app/profile/security/page'

const { mfaApi, refreshUser } = vi.hoisted(() => ({
  mfaApi: { status: vi.fn(), setup: vi.fn(), enable: vi.fn(), disable: vi.fn() },
  refreshUser: vi.fn(),
}))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ user: { id: 1 }, refreshUser }),
}))

vi.mock('@/contexts/i18n-context', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

vi.mock('@/lib/auth', () => ({
  mfaApi,
  authApi: { changePassword: vi.fn() },
}))

const DISABLED_MESSAGE = 'security.twoFactorDisabledMessage'
const ENABLED_MESSAGE = 'security.twoFactorEnabledMessage'
const SETUP_BUTTON = { name: 'security.setup2fa' }

describe('security page two-factor status', () => {
  beforeEach(() => {
    mfaApi.status.mockReset()
    mfaApi.setup.mockReset()
    mfaApi.enable.mockReset()
    mfaApi.disable.mockReset().mockResolvedValue(undefined)
    refreshUser.mockReset().mockResolvedValue({ id: 1 })
  })

  it('shows a loading state until the status is known', async () => {
    let resolveStatus: (status: unknown) => void = () => {}
    mfaApi.status.mockReturnValue(
      new Promise((resolve) => {
        resolveStatus = resolve
      })
    )

    render(<SecurityPage />)

    expect(screen.getByRole('status', { name: 'common.loading' })).toBeInTheDocument()
    expect(screen.queryByText(DISABLED_MESSAGE)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', SETUP_BUTTON)).not.toBeInTheDocument()

    resolveStatus({ mfaEnabled: false, backupCodesRemaining: 0 })

    expect(await screen.findByText(DISABLED_MESSAGE)).toBeInTheDocument()
    expect(screen.getByRole('button', SETUP_BUTTON)).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('shows an error instead of "disabled" when the status fails, and recovers on retry', async () => {
    mfaApi.status
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce({ mfaEnabled: true, backupCodesRemaining: 9 })

    render(<SecurityPage />)

    expect(await screen.findByText('common.unexpectedError')).toBeInTheDocument()
    expect(screen.queryByText(DISABLED_MESSAGE)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', SETUP_BUTTON)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'common.tryAgain' }))

    expect(await screen.findByText(ENABLED_MESSAGE)).toBeInTheDocument()
    expect(screen.queryByText('common.unexpectedError')).not.toBeInTheDocument()
  })

  it('gives the setup QR code the dimensions next/image requires', async () => {
    mfaApi.status.mockResolvedValue({ mfaEnabled: false, backupCodesRemaining: 0 })
    mfaApi.setup.mockResolvedValue({
      secret: 'SAMPLESECRET',
      qrCode: 'data:image/png;base64,AAAA',
      backupCodes: ['ACDEF-GHJKM'],
    })

    render(<SecurityPage />)
    fireEvent.click(await screen.findByRole('button', SETUP_BUTTON))

    const qrCode = await screen.findByAltText('security.qrCodeAlt')
    expect(qrCode).toHaveAttribute('width', '192')
    expect(qrCode).toHaveAttribute('height', '192')
  })

  it('disables MFA with a backup code', async () => {
    mfaApi.status.mockResolvedValue({ mfaEnabled: true, backupCodesRemaining: 10 })

    render(<SecurityPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'security.disable2fa' }))

    const input = screen.getByLabelText('security.disableCodeLabel')
    expect(input).toHaveAttribute('maxlength', '11')
    expect(input).not.toHaveAttribute('pattern')
    fireEvent.change(input, { target: { value: 'ACDEF-GHJKM' } })
    fireEvent.click(screen.getByRole('button', { name: 'security.disable' }))

    await waitFor(() => expect(mfaApi.disable).toHaveBeenCalledWith('ACDEF-GHJKM'))
    expect(await screen.findByText(DISABLED_MESSAGE)).toBeInTheDocument()
  })

  it('sends only the code to enable MFA', async () => {
    mfaApi.status.mockResolvedValue({ mfaEnabled: false, backupCodesRemaining: 0 })
    mfaApi.setup.mockResolvedValue({
      secret: 'SAMPLESECRET',
      qrCode: 'data:image/png;base64,AAAA',
      backupCodes: ['ACDEF-GHJKM'],
    })
    mfaApi.enable.mockResolvedValue(undefined)

    render(<SecurityPage />)
    fireEvent.click(await screen.findByRole('button', SETUP_BUTTON))
    fireEvent.change(await screen.findByLabelText('security.step3Label'), {
      target: { value: '123456' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'security.enable2fa' }))

    await waitFor(() => expect(mfaApi.enable).toHaveBeenCalledWith({ code: '123456' }))
  })

  it('still requires a 6-digit code to enable MFA', async () => {
    mfaApi.status.mockResolvedValue({ mfaEnabled: false, backupCodesRemaining: 0 })
    mfaApi.setup.mockResolvedValue({
      secret: 'SAMPLESECRET',
      qrCode: 'data:image/png;base64,AAAA',
      backupCodes: ['ACDEF-GHJKM'],
    })

    render(<SecurityPage />)
    fireEvent.click(await screen.findByRole('button', SETUP_BUTTON))
    fireEvent.change(await screen.findByLabelText('security.step3Label'), {
      target: { value: '12345' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'security.enable2fa' }))

    expect(await screen.findByText('Code must be 6 digits')).toBeInTheDocument()
    expect(mfaApi.enable).not.toHaveBeenCalled()
  })
})
