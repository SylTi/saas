import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthProvider, useAuth } from '@/contexts/auth-context'
import { api, ApiError, getCurrentTenantId } from '@/lib/api'
import { pendingVerification } from '@/lib/pending-verification'

const { me, login, logout } = vi.hoisted(() => ({ me: vi.fn(), login: vi.fn(), logout: vi.fn() }))

vi.mock('@/lib/auth', () => ({ authApi: { me, login, logout } }))

const user = { id: 1, email: 'user@example.test', role: 'user', currentTenantId: 7 }
const serverError = new ApiError(500, 'InternalError', 'boom')
const unauthorized = new ApiError(401, 'Unauthorized', 'Session expired')

function wrapper({ children }: { children: ReactNode }): React.ReactElement {
  return <AuthProvider initialHasUserInfoCookie initialUserRole="user">{children}</AuthProvider>
}

describe('AuthProvider', () => {
  beforeEach(() => {
    me.mockReset()
    login.mockReset()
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

  it('binds API requests to the account it shows until the session is gone', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: {} }) })
    vi.stubGlobal('fetch', fetchMock)
    me.mockResolvedValue({ ...user, id: 3 })
    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(result.current.user?.id).toBe(3))

    await api.get('/api/v1/tenants')
    expect(fetchMock).toHaveBeenLastCalledWith(
      expect.stringMatching(/\/api\/v1\/tenants\?expectedUserId=3$/),
      expect.anything()
    )

    me.mockResolvedValue(null)
    await act(async () => {
      await result.current.refreshUser()
    })
    await api.get('/api/v1/tenants')
    expect(fetchMock).toHaveBeenLastCalledWith(
      expect.stringMatching(/\/api\/v1\/tenants$/),
      expect.anything()
    )
    vi.unstubAllGlobals()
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

  describe('when an older session check answers late', () => {
    const switched = { ...user, currentTenantId: 8 }

    async function startSlowCheck(initial: typeof user | null = user): Promise<{
      result: { current: ReturnType<typeof useAuth> }
      slow: PromiseWithResolvers<typeof user | null>
    }> {
      me.mockResolvedValueOnce(initial)
      const { result } = renderHook(() => useAuth(), { wrapper })
      await waitFor(() => expect(result.current.isLoading).toBe(false))
      const slow = Promise.withResolvers<typeof user | null>()
      me.mockReturnValueOnce(slow.promise)
      act(() => void result.current.refreshUser())
      return { result, slow }
    }

    it('keeps the workspace of the newer answer', async () => {
      const { result, slow } = await startSlowCheck()
      me.mockResolvedValueOnce(switched)
      await act(async () => void (await result.current.refreshUser()))
      await act(async () => slow.resolve(user))

      expect(result.current.user).toEqual(switched)
      expect(document.cookie).toContain('tenant_id=8')
    })

    it.each([
      ['another account', { ...user, id: 2, email: 'other@example.test', currentTenantId: 9 }],
      ['signed out', null],
    ])('keeps the newer answer when it is %s', async (_, newer) => {
      const { result, slow } = await startSlowCheck()
      me.mockResolvedValueOnce(newer)
      await act(async () => void (await result.current.refreshUser()))
      await act(async () => slow.resolve(user))

      expect(result.current.user).toEqual(newer)
      expect(getCurrentTenantId()).toBe(newer?.currentTenantId ?? null)
    })

    it('ignores its failure', async () => {
      const { result, slow } = await startSlowCheck()
      me.mockResolvedValueOnce(switched)
      await act(async () => void (await result.current.refreshUser()))
      await act(async () => slow.reject(serverError))

      expect(result.current.sessionError).toBeNull()
    })

    it('still uses it when the newer check failed', async () => {
      const { result, slow } = await startSlowCheck()
      me.mockRejectedValueOnce(serverError)
      await act(async () => void (await result.current.refreshUser()))
      await act(async () => slow.resolve(switched))

      expect(result.current).toMatchObject({ user: switched, sessionError: null })
    })

    it('stays signed out after a logout', async () => {
      const { result, slow } = await startSlowCheck()
      logout.mockResolvedValue(undefined)
      await act(async () => result.current.logout())
      await act(async () => slow.resolve(user))

      expect(result.current.isAuthenticated).toBe(false)
      expect(document.cookie).not.toContain('tenant_id=7')
    })

    it('stays signed in after a login', async () => {
      const { result, slow } = await startSlowCheck(null)
      login.mockResolvedValue({ user })
      await act(async () => void (await result.current.login('user@example.test', 'password')))
      await act(async () => slow.resolve(null))

      expect(result.current.user).toEqual(user)
    })
  })
})
