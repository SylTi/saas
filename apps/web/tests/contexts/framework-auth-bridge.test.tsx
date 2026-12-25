import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthProvider } from '@/contexts/auth-context'
import { FrameworkAuthSync, FrameworkProvider, usePluginAuth } from '@/contexts/framework-context'
import { isPluginApiError } from '@saas/plugins-core/framework'
import { ApiError, api } from '@/lib/api'

const { me, logout } = vi.hoisted(() => ({ me: vi.fn(), logout: vi.fn() }))

vi.mock('@/lib/auth', () => ({ authApi: { me, login: vi.fn(), logout } }))

const user = { id: 1, email: 'user@example.test', fullName: 'Example User', role: 'user', currentTenantId: 7 }

function wrapper({ children }: { children: ReactNode }): React.ReactElement {
  return (
    <FrameworkProvider>
      <AuthProvider initialHasUserInfoCookie initialUserRole="user">
        <FrameworkAuthSync>{children}</FrameworkAuthSync>
      </AuthProvider>
    </FrameworkProvider>
  )
}

describe('FrameworkAuthSync auth bridge', () => {
  beforeEach(() => {
    me.mockReset()
    logout.mockReset()
  })

  it('exposes the user with the current tenant and the host api client', async () => {
    me.mockResolvedValue(user)
    const { result } = renderHook(() => usePluginAuth(), { wrapper })

    await waitFor(() => expect(result.current.isAuthenticated).toBe(true))
    expect(result.current.user).toEqual(user)
    expect(result.current.api).toBe(api)
  })

  it('refreshUser reloads the user through the auth context', async () => {
    me.mockResolvedValue(user)
    const { result } = renderHook(() => usePluginAuth(), { wrapper })
    await waitFor(() => expect(result.current.isAuthenticated).toBe(true))

    me.mockResolvedValue({ ...user, currentTenantId: 9 })
    await act(async () => {
      await expect(result.current.refreshUser()).resolves.toBeUndefined()
    })

    expect(result.current.user?.currentTenantId).toBe(9)
  })

  it('logout ends the session through the auth context', async () => {
    me.mockResolvedValue(user)
    logout.mockResolvedValue(undefined)
    const { result } = renderHook(() => usePluginAuth(), { wrapper })
    await waitFor(() => expect(result.current.isAuthenticated).toBe(true))

    await act(async () => {
      await result.current.logout()
    })

    expect(logout).toHaveBeenCalledOnce()
    expect(result.current.user).toBeNull()
    expect(result.current.isAuthenticated).toBe(false)
  })

  it('core ApiError is recognised as the plugin api error', () => {
    expect(isPluginApiError(new ApiError(404, 'NotFound', 'Not found'))).toBe(true)
  })
})
