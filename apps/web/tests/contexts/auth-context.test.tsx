import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthProvider, useAuth } from '@/contexts/auth-context'
import { ApiError } from '@/lib/api'
import { pendingVerification } from '@/lib/pending-verification'

const { me, logout } = vi.hoisted(() => ({ me: vi.fn(), logout: vi.fn() }))

vi.mock('@/lib/auth', () => ({ authApi: { me, logout } }))

const user = { id: 1, email: 'user@example.test', role: 'user', currentTenantId: 7 }
const serverError = new ApiError(500, 'InternalError', 'boom')
const unauthorized = new ApiError(401, 'Unauthorized', 'Session expired')

function wrapper({ children }: { children: ReactNode }): React.ReactElement {
  return <AuthProvider initialHasUserInfoCookie initialUserRole="user">{children}</AuthProvider>
}

describe('AuthProvider', () => {
  beforeEach(() => {
    me.mockReset()
    logout.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps the user and exposes the error when a session check fails', async () => {
    me.mockResolvedValue(user)
    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(result.current.user).toEqual(user))

    me.mockRejectedValue(serverError)
    await act(async () => {
      expect(await result.current.refreshUser()).toBeNull()
    })

    expect(result.current.isAuthenticated).toBe(true)
    expect(result.current.sessionError).toBe(serverError)
    expect(document.cookie).toContain('tenant_id=7')
  })

  it('clears the user when the API says the session is gone', async () => {
    me.mockResolvedValue(user)
    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(result.current.user).toEqual(user))

    me.mockResolvedValue(null)
    await act(async () => {
      await result.current.refreshUser()
    })

    expect(result.current.isAuthenticated).toBe(false)
    expect(result.current.hasUserInfoCookie).toBe(false)
    expect(result.current.sessionError).toBeNull()
  })

  it('does not report a signed-in browser as signed out when the first check fails, and retries', async () => {
    vi.useFakeTimers()
    me.mockRejectedValueOnce(serverError).mockResolvedValue(user)
    const { result } = renderHook(() => useAuth(), { wrapper })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(result.current).toMatchObject({ user: null, isLoading: true, sessionError: serverError })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })

    expect(result.current).toMatchObject({ user, isLoading: false, sessionError: null })
  })

  it('completes logout when the session has already expired', async () => {
    me.mockResolvedValue(user)
    logout.mockRejectedValue(unauthorized)
    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(result.current.user).toEqual(user))

    await act(async () => {
      await result.current.logout()
    })

    expect(result.current.user).toBeNull()
  })

  it('forgets a pending email verification on logout, not while signed out', async () => {
    pendingVerification.store('secret-token')
    // Signed out: the token waits for the sign-in
    me.mockResolvedValue(null)
    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(pendingVerification.read()).toBe('secret-token')

    logout.mockResolvedValue(undefined)
    await act(async () => {
      await result.current.logout()
    })

    expect(pendingVerification.read()).toBeNull()
  })

  it('stays signed in when logout fails for another reason', async () => {
    me.mockResolvedValue(user)
    logout.mockRejectedValue(serverError)
    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(result.current.user).toEqual(user))

    await act(async () => {
      await expect(result.current.logout()).rejects.toBe(serverError)
    })

    expect(result.current.user).toEqual(user)
  })
})
