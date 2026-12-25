import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import NewTenantPage from '@/app/tenant/new/page'

const { auth, router } = vi.hoisted(() => ({
  auth: {
    user: null as { id: number } | null,
    isLoading: true,
    refreshUser: vi.fn(),
  },
  router: { push: vi.fn(), back: vi.fn() },
}))

vi.mock('next/navigation', () => ({
  useRouter: () => router,
}))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => auth,
}))

vi.mock('@/contexts/i18n-context', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

vi.mock('@/lib/api', () => ({
  tenantsApi: { create: vi.fn(), switch: vi.fn() },
  ApiError: class ApiError extends Error {},
}))

describe('new tenant page', () => {
  beforeEach(() => {
    auth.user = null
    auth.isLoading = true
    router.push.mockReset()
  })

  it('stays on the page while the session loads, then shows the form', () => {
    const { rerender } = render(<NewTenantPage />)
    expect(router.push).not.toHaveBeenCalled()

    auth.user = { id: 1 }
    auth.isLoading = false
    rerender(<NewTenantPage />)

    expect(screen.getByLabelText('tenantNew.teamName')).toBeInTheDocument()
    expect(router.push).not.toHaveBeenCalled()
  })

  it('redirects to login once loading ends without a user', async () => {
    const { rerender } = render(<NewTenantPage />)

    auth.isLoading = false
    rerender(<NewTenantPage />)

    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/login'))
  })
})
