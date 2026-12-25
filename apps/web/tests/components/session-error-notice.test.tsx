import { render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionErrorNotice } from '@/components/session-error-notice'

const { error, dismiss, useAuth, t } = vi.hoisted(() => ({
  error: vi.fn(),
  dismiss: vi.fn(),
  useAuth: vi.fn(),
  t: (key: string): string => key,
}))

vi.mock('sonner', () => ({ toast: { error, dismiss } }))
vi.mock('@/contexts/auth-context', () => ({ useAuth }))
vi.mock('@/contexts/i18n-context', () => ({ useI18n: () => ({ t }) }))

describe('SessionErrorNotice', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('shows the notice while the check fails and removes it on recovery', () => {
    useAuth.mockReturnValue({ sessionError: new Error('down'), hasUserInfoCookie: true })
    const { rerender } = render(<SessionErrorNotice />)
    expect(error).toHaveBeenCalledWith('auth.session.unavailable', expect.anything())

    useAuth.mockReturnValue({ sessionError: null, hasUserInfoCookie: true })
    rerender(<SessionErrorNotice />)
    expect(dismiss).toHaveBeenCalledTimes(1)
  })

  it('stays silent for visitors who are not signed in', () => {
    useAuth.mockReturnValue({ sessionError: new Error('down'), hasUserInfoCookie: false })
    render(<SessionErrorNotice />)
    expect(error).not.toHaveBeenCalled()
  })
})
