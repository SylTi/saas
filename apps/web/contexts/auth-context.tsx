'use client'

import { createContext, useContext, useEffect, useState, useCallback, useMemo, useRef, type ReactNode } from 'react'
import type { UserDTO } from '@saas/shared'
import { authApi } from '@/lib/auth'
import { ApiError, setDisplayedAccount, setTenantId } from '@/lib/api'
import { pendingVerification } from '@/lib/pending-verification'

const SYNC_INTERVAL_MS = 60_000
const RETRY_INTERVAL_MS = 10_000

interface AuthContextType {
  user: UserDTO | null
  /** True until the session state is known, including while the API cannot answer for a signed-in browser */
  isLoading: boolean
  isAuthenticated: boolean
  /** Why the last session check got no answer. The session itself is kept. */
  sessionError: Error | null
  hasUserInfoCookie: boolean
  userRole: UserDTO['role'] | null
  login: (email: string, password: string, mfaCode?: string) => Promise<{ requiresMfa?: boolean }>
  logout: () => Promise<void>
  refreshUser: () => Promise<UserDTO | null>
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

export function AuthProvider({
  children,
  initialHasUserInfoCookie = false,
  initialUserRole = null,
}: {
  children: ReactNode
  initialHasUserInfoCookie?: boolean
  initialUserRole?: UserDTO['role'] | null
}): React.ReactElement {
  const [user, setUser] = useState<UserDTO | null>(null)
  const [isInitializing, setIsInitializing] = useState(true)
  const [sessionError, setSessionError] = useState<Error | null>(null)
  const [hasUserInfoCookie, setHasUserInfoCookie] = useState(initialHasUserInfoCookie)
  const [userRole, setUserRole] = useState<UserDTO['role'] | null>(initialUserRole)
  // A session check is numbered when it starts, a login or logout when it succeeds, so that a
  // late answer cannot undo a newer change
  const lastRequest = useRef(0)
  const appliedRequest = useRef(0)

  const applyUser = useCallback((userData: UserDTO): void => {
    setUser(userData)
    setSessionError(null)
    setHasUserInfoCookie(true)
    setUserRole(userData.role)
    setDisplayedAccount({ userId: userData.id, tenantId: userData.currentTenantId ?? null })

    // Set tenant cookie for API requests
    if (userData.currentTenantId) {
      setTenantId(userData.currentTenantId)
      return
    }
    setTenantId(null)
  }, [])

  const clearAuthState = useCallback((): void => {
    setUser(null)
    setSessionError(null)
    setHasUserInfoCookie(false)
    setUserRole(null)
    setDisplayedAccount(null)
    setTenantId(null)
  }, [])

  const refreshUser = useCallback(async () => {
    const request = ++lastRequest.current
    try {
      const userData = await authApi.me()
      if (request < appliedRequest.current) {
        return userData
      }
      appliedRequest.current = request
      if (userData?.id) {
        applyUser(userData)
        return userData
      }
      clearAuthState()
      return null
    } catch (error) {
      // authApi.me() returns null for a 401. Anything thrown is a failure to get an answer.
      if (request > appliedRequest.current) {
        setSessionError(error instanceof Error ? error : new Error(String(error)))
      }
      return null
    }
  }, [applyUser, clearAuthState])

  useEffect(() => {
    const initAuth = async (): Promise<void> => {
      try {
        await refreshUser()
      } finally {
        setIsInitializing(false)
      }
    }

    initAuth()
  }, [refreshUser])

  const login = useCallback(
    async (
      email: string,
      password: string,
      mfaCode?: string
    ): Promise<{ requiresMfa?: boolean }> => {
      const result = await authApi.login({ email, password, mfaCode })

      if (result.requiresMfa) {
        return { requiresMfa: true }
      }

      if (result.user?.id) {
        appliedRequest.current = ++lastRequest.current
        applyUser(result.user)
        return {}
      }

      const refreshedUser = await refreshUser()
      if (!refreshedUser) {
        throw new Error('Unable to establish authenticated session')
      }

      return {}
    },
    [applyUser, refreshUser]
  )

  const logout = useCallback(async () => {
    try {
      await authApi.logout()
    } catch (error) {
      // 401: the session has already expired, so there is nothing left to end on the server
      if (!(error instanceof ApiError && error.statusCode === 401)) {
        throw error
      }
    }
    pendingVerification.clear()
    appliedRequest.current = ++lastRequest.current
    clearAuthState()
  }, [clearAuthState])

  const hasSessionError = sessionError !== null
  const isLoading = isInitializing || (!user && hasUserInfoCookie && hasSessionError)

  useEffect(() => {
    if (isInitializing || (!user && !hasSessionError)) {
      return
    }

    const syncWhenVisible = (): void => {
      if (document.visibilityState === 'visible') {
        void refreshUser()
      }
    }

    const intervalId = window.setInterval(syncWhenVisible, user ? SYNC_INTERVAL_MS : RETRY_INTERVAL_MS)
    document.addEventListener('visibilitychange', syncWhenVisible)

    return () => {
      window.clearInterval(intervalId)
      document.removeEventListener('visibilitychange', syncWhenVisible)
    }
  }, [isInitializing, hasSessionError, refreshUser, user])

  // Memoize context value to prevent unnecessary re-renders of consumers
  // Without this, every AuthProvider render creates a new value object,
  // causing all useAuth() consumers to re-render even if values are unchanged.
  const value = useMemo<AuthContextType>(
    () => ({
      user,
      isLoading,
      isAuthenticated: !!user,
      sessionError,
      hasUserInfoCookie,
      userRole,
      login,
      logout,
      refreshUser,
    }),
    [user, isLoading, sessionError, hasUserInfoCookie, userRole, login, logout, refreshUser]
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext)
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}
