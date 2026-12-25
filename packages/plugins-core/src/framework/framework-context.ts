/**
 * Framework Context Types and Consumer Hook
 *
 * This module defines the interface for framework primitives that the
 * skeleton provides to plugins. The actual context is created and
 * provided by the skeleton (e.g., Next.js app).
 *
 * Plugins can use useFramework() to access these primitives in their
 * AppProviders component.
 */

import { createContext, useContext, type ComponentType, type ReactNode } from 'react'

/**
 * Router adapter interface.
 * Abstracts framework-specific router for plugins.
 */
export interface RouterAdapter {
  push: (path: string) => void
  replace: (path: string) => void
  back: () => void
  refresh: () => void
  pathname: string
  searchParams: URLSearchParams
}

/**
 * Link component props interface.
 */
export interface FrameworkLinkProps {
  href: string
  children: ReactNode
  className?: string
  prefetch?: boolean
  replace?: boolean
  scroll?: boolean
  onClick?: (e: React.MouseEvent) => void
}

/**
 * Image component props interface.
 */
export interface FrameworkImageProps {
  src: string
  alt: string
  width?: number
  height?: number
  className?: string
  priority?: boolean
  fill?: boolean
}

/**
 * Theme bridge interface.
 * Lets the skeleton expose theme control to plugins in a framework-agnostic way.
 */
export interface ThemeBridge {
  /** Get current theme identifier (e.g., 'light', 'dark', 'sepia'). */
  getTheme: () => string
  /** Set active theme identifier. */
  setTheme: (theme: string) => void
  /** Toggle theme when host supports a default cycle. */
  toggleTheme?: () => void
  /** Optional discovery of available theme identifiers. */
  listThemes?: () => string[]
  /** Subscribe to theme changes. Returns an unsubscribe function. */
  subscribe: (listener: (theme: string) => void) => () => void
}

/**
 * Error a failed AuthBridge `api` request rejects with: the host's own API error.
 * Narrow an unknown error with isPluginApiError().
 */
export interface PluginApiError extends Error {
  name: 'ApiError'
  /** HTTP status of the response */
  statusCode: number
  /** Error code from the response body ('UnknownError' when it has none) */
  error: string
  /** Validation errors, when the endpoint returns them */
  errors?: Array<{ field: string; message: string; rule: string }>
}

/**
 * True when `error` is the error a failed AuthBridge `api` request rejects with.
 */
export function isPluginApiError(error: unknown): error is PluginApiError {
  return error instanceof Error && error.name === 'ApiError' && typeof (error as PluginApiError).statusCode === 'number'
}

/**
 * Authenticated requester: the host's own API client, with the same session cookie,
 * XSRF token and tenant header as the host's pages. Endpoints are API paths such as '/api/v1/...'.
 * A non-2xx response rejects with a PluginApiError.
 */
export interface PluginApiClient {
  get<T>(endpoint: string): Promise<{ data?: T }>
  post<T>(endpoint: string, body?: unknown): Promise<{ data?: T }>
  put<T>(endpoint: string, body?: unknown): Promise<{ data?: T }>
  delete<T>(endpoint: string): Promise<{ data?: T }>
}

/**
 * Auth bridge interface.
 * Lets the skeleton expose the signed-in session to plugins in a framework-agnostic way.
 */
export interface AuthBridge {
  /** Current authenticated user, or null if not logged in / still loading. */
  user: {
    id: number
    email: string
    fullName: string | null
    role: string
    /** Workspace (tenant) the user is working in, or null if none */
    currentTenantId: number | null
  } | null
  /** Whether the auth state is still being resolved. */
  isLoading: boolean
  /** Convenience flag: true when user is non-null. */
  isAuthenticated: boolean
  /** Reload the user from the server (e.g. after changing their profile or workspace). */
  refreshUser: () => Promise<void>
  /** End the session. The host updates its auth state; navigating afterwards is up to the caller. */
  logout: () => Promise<void>
  /** Authenticated requester bound to this session. */
  api: PluginApiClient
}

/**
 * Framework context value.
 * Provided by skeleton, consumed by plugins.
 */
export interface FrameworkContextValue {
  /** Router adapter for navigation */
  router: RouterAdapter
  /** Link component adapter */
  Link: ComponentType<FrameworkLinkProps>
  /** Image component adapter */
  Image: ComponentType<FrameworkImageProps>
  /** Theme bridge adapter */
  theme: ThemeBridge
  /** Auth bridge adapter (optional — absent in standalone / safe-mode) */
  auth?: AuthBridge
}

/**
 * Framework context.
 * Created here so both skeleton and plugins can reference the same context.
 * Skeleton provides the value, plugins consume it.
 */
export const FrameworkContext = createContext<FrameworkContextValue | null>(null)

/**
 * Hook to access framework context.
 * Returns null if used outside FrameworkProvider (e.g., in standalone mode).
 *
 * Plugins should handle null gracefully for standalone/safe-mode scenarios.
 */
export function useFramework(): FrameworkContextValue | null {
  return useContext(FrameworkContext)
}

/**
 * Hook to access framework context (throws if unavailable).
 * Use this in components that require framework primitives.
 */
export function useFrameworkRequired(): FrameworkContextValue {
  const context = useContext(FrameworkContext)
  if (!context) {
    throw new Error('useFrameworkRequired must be used within a FrameworkProvider')
  }
  return context
}

function rejectNoHostSession(): Promise<never> {
  return Promise.reject(new Error('usePluginAuth: no host session (not rendered inside the host app\'s FrameworkProvider)'))
}

/**
 * Returned by usePluginAuth() outside a FrameworkProvider: loading, no user,
 * and every function rejects with an Error that says there is no host session.
 */
const NO_HOST_AUTH: AuthBridge = {
  user: null,
  isLoading: true,
  isAuthenticated: false,
  refreshUser: rejectNoHostSession,
  logout: rejectNoHostSession,
  api: {
    get: rejectNoHostSession,
    post: rejectNoHostSession,
    put: rejectNoHostSession,
    delete: rejectNoHostSession,
  },
}

/**
 * Hook to access the signed-in session from the framework context.
 * Outside a FrameworkProvider it returns a default that stays loading with no user,
 * and whose functions reject with an Error (no host session).
 *
 * Plugins should use this instead of importing the host app's auth context directly.
 */
export function usePluginAuth(): AuthBridge {
  const fw = useContext(FrameworkContext)
  return fw?.auth ?? NO_HOST_AUTH
}
