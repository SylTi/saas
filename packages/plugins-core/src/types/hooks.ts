/**
 * Plugin Hook Definitions
 *
 * WordPress-style hooks for plugin extensibility.
 * Two types: filters (modify data) and actions (side effects).
 */

import type { NotificationDeliveryRequest, TenantScopedDbClient } from './server.js'

/**
 * Priority levels for hook execution.
 * Lower numbers execute first.
 */
export const HOOK_PRIORITY = {
  HIGHEST: 0,
  HIGH: 25,
  NORMAL: 50,
  LOW: 75,
  LOWEST: 100,
} as const

export type HookPriority = (typeof HOOK_PRIORITY)[keyof typeof HOOK_PRIORITY] | number

/**
 * Last argument of every plugin listener, after the arguments of the dispatch.
 */
export interface HookListenerContext {
  /**
   * Bound to the tenant of the event. Use it for every query, and never open a transaction:
   * the caller waits with its connection, so a second one can exhaust the pool. The writes are
   * kept when the listener returns and undone when it throws.
   *
   * Absent when the event has no tenant, when the plugin has no database capability, and for
   * `tenantless` listeners.
   */
  tenantDb?: TenantScopedDbClient
}

/**
 * Filter callback - receives data and returns modified data.
 * Filters are pure functions that transform data.
 */
export type FilterCallback<T = unknown> = (data: T, context?: Record<string, unknown>) => T | Promise<T>

/**
 * Action callback - receives data and performs side effects.
 * Actions don't return values.
 */
export type ActionCallback<T = unknown> = (data: T, context?: Record<string, unknown>) => void | Promise<void>

/**
 * Registered hook handler with metadata.
 */
export interface HookHandler<T = unknown> {
  /** Plugin that registered this hook */
  pluginId: string
  /** Hook callback function */
  callback: FilterCallback<T> | ActionCallback<T>
  /** Execution priority (lower = earlier) */
  priority: HookPriority
  /** Order of registration (for stable sorting) */
  registrationOrder: number
  /** Runs whether or not the plugin is enabled for the tenant of the event */
  tenantless: boolean
}

/**
 * Hook registration options.
 */
export interface HookRegistrationOptions {
  /** Execution priority (default: NORMAL) */
  priority?: HookPriority
  /**
   * Receive the hook whatever the state of the plugin for the tenant of the event. The core
   * does not check the tenant: the handler must check by itself that the plugin is enabled
   * for the tenant it ends up acting on, with `pluginState.isEnabledForTenant()`.
   */
  tenantless?: boolean
}

/**
 * Hook registration declared in plugin.meta.json.
 */
export interface HookRegistration {
  /** Hook name (e.g., 'nav:items', 'dashboard:widgets') */
  hook: string
  /** Handler function name to call */
  handler: string
  /** Execution priority */
  priority?: HookPriority
  /** Same as `tenantless` in HookRegistrationOptions */
  tenantless?: boolean
}

/**
 * Type maps that plugins can augment for strongly-typed hooks.
 */
export interface ServerActionHooks {}
export interface ServerFilterHooks {
  'notification:deliver': [
    deliver: boolean,
    notification: NotificationDeliveryRequest,
    context: HookListenerContext,
  ]
}
export interface ClientFilterHooks {}

/**
 * Plugin-facing hook contract: listener registration only.
 * Dispatch methods are intentionally excluded from this surface.
 * The last argument is a priority, or the options of the registration.
 */
export interface HookListenerRegistry {
  registerAction<H extends keyof ServerActionHooks & string>(
    hook: H,
    cb: (
      ...args: ServerActionHooks[H] extends unknown[] ? ServerActionHooks[H] : unknown[]
    ) => void | Promise<void>,
    options?: number | HookRegistrationOptions
  ): () => void
  registerAction(
    hook: string,
    cb: (...args: unknown[]) => void | Promise<void>,
    options?: number | HookRegistrationOptions
  ): () => void

  registerFilter<H extends keyof ServerFilterHooks & string>(
    hook: H,
    cb: (
      ...args: ServerFilterHooks[H] extends unknown[] ? ServerFilterHooks[H] : unknown[]
    ) => unknown | Promise<unknown>,
    options?: number | HookRegistrationOptions
  ): () => void
  registerFilter(
    hook: string,
    cb: (...args: unknown[]) => unknown | Promise<unknown>,
    options?: number | HookRegistrationOptions
  ): () => void
}

/**
 * Browser-side listener registration contract (filters only).
 */
export interface ClientHookListenerRegistry {
  registerFilter<H extends keyof ClientFilterHooks & string>(
    hook: H,
    cb: (
      ...args: ClientFilterHooks[H] extends unknown[] ? ClientFilterHooks[H] : unknown[]
    ) => unknown | Promise<unknown>,
    priority?: number
  ): () => void
  registerFilter(
    hook: string,
    cb: (...args: unknown[]) => unknown | Promise<unknown>,
    priority?: number
  ): () => void
}

/**
 * Outcome of an action dispatch. Both are 0 when nothing handled the action.
 * A handler that catches its own error counts as succeeded: to report a failure, it must throw.
 */
export interface HookDispatchResult {
  /** Handlers that ran without throwing */
  succeeded: number
  /** Handlers that threw. Their errors are logged, never passed to the dispatcher */
  failed: number
}

/**
 * Decides which plugins may handle a hook dispatched for a tenant.
 * Called at most once per dispatch, before the first handler runs, with the plugins that have
 * a handler that is not tenantless. Returns the allowed plugin IDs, or null when the event was
 * rolled back: then no plugin handler runs, tenantless ones included.
 */
export type HookTenantGate = (dispatch: {
  hookName: string
  tenantId: number
  pluginIds: string[]
}) => Promise<ReadonlySet<string> | null>

/** Calls one plugin listener with its context. Rejects when the listener fails */
export type HookListenerRunner = <T>(
  listener: Pick<HookHandler, 'pluginId' | 'tenantless'>,
  call: (context: HookListenerContext) => Promise<T>
) => Promise<T>

/**
 * Gives the plugin listeners of a dispatch their context. Called once per dispatch, with the
 * listeners that are going to run, one after the other, when `run` is called.
 */
export type HookConnector = <T>(
  dispatch: {
    hookName: string
    tenantId: number | null
    listeners: ReadonlyArray<Pick<HookHandler, 'pluginId' | 'tenantless'>>
  },
  run: (runListener: HookListenerRunner) => Promise<T>
) => Promise<T>

/**
 * Core-internal hook contract with dispatch APIs.
 */
export interface HookRegistryInternal extends HookListenerRegistry {
  dispatchAction(hookName: string, ...args: unknown[]): Promise<HookDispatchResult>
  applyFilters<T>(hookName: string, initial: T, ...args: unknown[]): Promise<T>
}

/**
 * Built-in filter hooks.
 */
export const FILTER_HOOKS = {
  // Navigation (legacy - kept for backward compatibility)
  'nav:items': 'nav:items',
  'nav:user-menu': 'nav:user-menu',

  // Navigation V2 - section-based nav model
  'ui:nav:main': 'ui:nav:main',
  'ui:nav:admin': 'ui:nav:admin',
  'ui:user:menu': 'ui:user:menu',

  // Theme configuration
  'ui:theme:config': 'ui:theme:config',

  // Dashboard
  'dashboard:widgets': 'dashboard:widgets',
  'dashboard:stats': 'dashboard:stats',

  // Header
  'ui:header:actions': 'ui:header:actions',

  // Settings
  'settings:sections': 'settings:sections',

  // API responses (server-side)
  'api:response': 'api:response',

  // Notifications (server-side): false suppresses the notification
  'notification:deliver': 'notification:deliver',
} as const

export type FilterHook = (typeof FILTER_HOOKS)[keyof typeof FILTER_HOOKS]

/**
 * Built-in action hooks.
 *
 * Aligned with plugin spec (section 2.2) plus additions for analytics
 * (DAU/MAU, MRR/ARR, Churn, LTV tracking).
 */
export const ACTION_HOOKS = {
  // Lifecycle
  'app:boot': 'app:boot',
  'app:ready': 'app:ready',
  'app:shutdown': 'app:shutdown',
  'app:resources.register': 'app:resources.register',

  // Auth (spec: section 2.2)
  'auth:registered': 'auth:registered',
  'auth:logged_in': 'auth:logged_in',
  'auth:logged_out': 'auth:logged_out',
  'auth:mfa_verified': 'auth:mfa_verified',
  'auth:password_reset': 'auth:password_reset',

  // Teams / Tenancy (spec: section 2.2 + additions)
  'team:created': 'team:created',
  'team:updated': 'team:updated',
  'team:deleted': 'team:deleted',
  'team:member_added': 'team:member_added',
  'team:member_removed': 'team:member_removed',
  'team:member_left': 'team:member_left',
  'team:switched': 'team:switched',

  // Billing (spec: section 2.2 + additions)
  'billing:customer_created': 'billing:customer_created',
  'billing:subscription_created': 'billing:subscription_created',
  'billing:subscription_updated': 'billing:subscription_updated',
  'billing:subscription_cancelled': 'billing:subscription_cancelled',
  'billing:invoice_paid': 'billing:invoice_paid',
  'billing:payment_failed': 'billing:payment_failed',
  'billing:purchase_completed': 'billing:purchase_completed',
  'billing:purchase_refunded': 'billing:purchase_refunded',

  // Compliance & System (spec: section 2.2) — observe only
  'audit:record': 'audit:record',
} as const

export type ActionHook = (typeof ACTION_HOOKS)[keyof typeof ACTION_HOOKS]
