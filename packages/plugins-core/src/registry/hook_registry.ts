/**
 * Hook Registry
 *
 * Central registry for plugin hooks (filters and actions).
 * Implements WordPress-style hook system with priority ordering.
 *
 * Ordering: Hooks execute in (priority ASC, registrationOrder ASC) order.
 * This ensures deterministic execution order.
 */

import type {
  FilterCallback,
  ActionCallback,
  HookConnector,
  HookDispatchResult,
  HookHandler,
  HookListenerRunner,
  HookRegistrationOptions,
  HookTenantGate,
} from '../types/hooks.js'
import { HOOK_PRIORITY } from '../types/hooks.js'

/** Owner of the handlers registered by the core. They run for every tenant. */
const CORE_HANDLER_ID = '__core__'

/**
 * Tenant named by a hook payload or context: the `tenantId` of the first one that has a
 * valid ID. The navigation context carries it as a string.
 */
function findTenantId(candidates: unknown[]): number | null {
  for (const candidate of candidates) {
    if (typeof candidate !== 'object' || candidate === null || !('tenantId' in candidate)) {
      continue
    }
    const { tenantId } = candidate
    const id = typeof tenantId === 'string' ? Number(tenantId) : tenantId
    if (typeof id === 'number' && Number.isInteger(id) && id > 0) {
      return id
    }
  }
  return null
}

/** Without a connector, listeners get an empty context */
const runWithoutConnector: HookListenerRunner = (_listener, call) => call({})

/**
 * Call a handler. Plugin listeners get their context after the arguments of the dispatch.
 */
async function callHandler(
  handler: HookHandler<unknown>,
  args: unknown[],
  runListener: HookListenerRunner,
  check: (result: unknown) => void = () => {}
): Promise<unknown> {
  const callback = handler.callback as (...args: unknown[]) => unknown
  if (handler.pluginId === CORE_HANDLER_ID) {
    const result = await callback(...args)
    check(result)
    return result
  }
  return runListener(handler, async (context) => {
    const result = await callback(...args, context)
    // In here, so that a refused result also undoes what the listener wrote
    check(result)
    return result
  })
}

function resolveOptions(
  options: number | HookRegistrationOptions = {}
): Pick<HookHandler, 'priority' | 'tenantless'> {
  const { priority, tenantless } = typeof options === 'number' ? { priority: options } : options
  return { priority: priority ?? HOOK_PRIORITY.NORMAL, tenantless: tenantless === true }
}

/**
 * Hook Registry for managing filters and actions.
 */
export class HookRegistry {
  private filters: Map<string, HookHandler<unknown>[]> = new Map()
  private actions: Map<string, HookHandler<unknown>[]> = new Map()
  private registrationCounter: number = 0
  private tenantGate: HookTenantGate | null = null
  private connector: HookConnector | null = null
  private actionTracker: ((dispatch: Promise<HookDispatchResult>) => void) | null = null

  /**
   * Install the check that limits the hooks dispatched for a tenant to the plugins enabled
   * for it. Without one, every handler runs.
   */
  setTenantGate(gate: HookTenantGate | null): void {
    this.tenantGate = gate
  }

  /**
   * Install the function that gives plugin listeners their context, a database client included.
   */
  setConnector(connector: HookConnector | null): void {
    this.connector = connector
  }

  /**
   * Install a function that receives the promise of every action dispatch. Callers often do
   * not await it, and a process that is about to exit may have to.
   */
  setActionTracker(tracker: ((dispatch: Promise<HookDispatchResult>) => void) | null): void {
    this.actionTracker = tracker
  }

  /**
   * Register a filter hook.
   * Filters modify data and return it.
   */
  addFilter<T = unknown>(
    hookName: string,
    pluginId: string,
    callback: FilterCallback<T>,
    options?: number | HookRegistrationOptions
  ): () => void {
    const handler: HookHandler<unknown> = {
      pluginId,
      callback: callback as FilterCallback<unknown>,
      ...resolveOptions(options),
      registrationOrder: this.registrationCounter++,
    }

    const handlers = this.filters.get(hookName) ?? []
    handlers.push(handler)
    this.sortHandlers(handlers)
    this.filters.set(hookName, handlers)

    return () => {
      this.removeHandlers(this.filters, hookName, (h) => h === handler)
    }
  }

  /**
   * Register an action hook.
   * Actions perform side effects without returning data.
   */
  addAction<T = unknown>(
    hookName: string,
    pluginId: string,
    callback: ActionCallback<T>,
    options?: number | HookRegistrationOptions
  ): () => void {
    const handler: HookHandler<unknown> = {
      pluginId,
      callback: callback as ActionCallback<unknown>,
      ...resolveOptions(options),
      registrationOrder: this.registrationCounter++,
    }

    const handlers = this.actions.get(hookName) ?? []
    handlers.push(handler)
    this.sortHandlers(handlers)
    this.actions.set(hookName, handlers)

    return () => {
      this.removeHandlers(this.actions, hookName, (h) => h === handler)
    }
  }

  /**
   * Listener-only registration API for core-owned listeners.
   * Plugin listeners should use plugin-specific adapters that stamp pluginId.
   */
  registerAction(
    hookName: string,
    callback: (...args: unknown[]) => void | Promise<void>,
    options?: number | HookRegistrationOptions
  ): () => void {
    return this.addAction(hookName, CORE_HANDLER_ID, callback, options)
  }

  /**
   * Listener-only registration API for core-owned listeners.
   * Plugin listeners should use plugin-specific adapters that stamp pluginId.
   */
  registerFilter(
    hookName: string,
    callback: (...args: unknown[]) => unknown | Promise<unknown>,
    options?: number | HookRegistrationOptions
  ): () => void {
    return this.addFilter(hookName, CORE_HANDLER_ID, callback, options)
  }

  /**
   * Remove a filter hook.
   */
  removeFilter(hookName: string, pluginId: string): boolean {
    return this.removeHandlers(this.filters, hookName, (h) => h.pluginId === pluginId)
  }

  /**
   * Remove an action hook.
   */
  removeAction(hookName: string, pluginId: string): boolean {
    return this.removeHandlers(this.actions, hookName, (h) => h.pluginId === pluginId)
  }

  /**
   * Remove all hooks registered by a plugin.
   * Called when a plugin is disabled or quarantined.
   */
  removeAllPluginHooks(pluginId: string): void {
    for (const [hookName, handlers] of this.filters) {
      const filtered = handlers.filter((h) => h.pluginId !== pluginId)
      if (filtered.length === 0) {
        this.filters.delete(hookName)
      } else {
        this.filters.set(hookName, filtered)
      }
    }

    for (const [hookName, handlers] of this.actions) {
      const filtered = handlers.filter((h) => h.pluginId !== pluginId)
      if (filtered.length === 0) {
        this.actions.delete(hookName)
      } else {
        this.actions.set(hookName, filtered)
      }
    }
  }

  /**
   * Apply filters to data.
   * Runs all registered filter callbacks in priority order.
   * If a filter throws, the error is logged and the next filter is called.
   * When an argument after the value names a tenant, plugins disabled for it are skipped.
   */
  async applyFilters<T>(hookName: string, value: T, ...args: unknown[]): Promise<T> {
    return this.applyFiltersForTenant(findTenantId(args), hookName, value, ...args)
  }

  /**
   * Apply filters for a tenant the caller already verified. Null runs every filter.
   */
  async applyFiltersForTenant<T>(
    tenantId: number | null,
    hookName: string,
    value: T,
    ...args: unknown[]
  ): Promise<T> {
    return this.runFilters(hookName, tenantId, value, args)
  }

  /**
   * Apply filters whose results must satisfy a contract.
   * Each filter gets its own copy of the current value. If it throws or returns an
   * invalid value, the error is logged and everything it did is discarded.
   */
  async applyValidatedFilters<T>(
    hookName: string,
    value: T,
    contract: { clone: (value: T) => T; isValid: (value: unknown) => value is T },
    ...args: unknown[]
  ): Promise<T> {
    return this.runFilters(hookName, findTenantId(args), value, args, contract)
  }

  /**
   * Run each filter in priority order, keeping the previous value when one fails.
   */
  private async runFilters<T>(
    hookName: string,
    tenantId: number | null,
    value: T,
    args: unknown[],
    contract?: { clone: (value: T) => T; isValid: (value: unknown) => value is T }
  ): Promise<T> {
    const handlers = await this.selectHandlers(this.filters, hookName, tenantId)
    const check = (result: unknown): void => {
      if (contract && !contract.isValid(result)) {
        throw new Error('Filter returned an invalid value; its result was discarded')
      }
    }

    const filterAll = async (runListener: HookListenerRunner): Promise<T> => {
      let result = value
      for (const handler of handlers) {
        try {
          const current = contract ? contract.clone(result) : result
          result = (await callHandler(handler, [current, ...args], runListener, check)) as T
        } catch (error) {
          // Log error but continue with other filters (error isolation)
          console.error(
            `[HookRegistry] Filter error in plugin "${handler.pluginId}" for hook "${hookName}":`,
            error
          )
        }
      }
      return result
    }

    try {
      return await this.connect(hookName, tenantId, handlers, filterAll)
    } catch (error) {
      console.error(`[HookRegistry] Filters of hook "${hookName}" discarded:`, error)
      return value
    }
  }

  /**
   * Run the handlers through the connector. Rejects when it cannot keep their work.
   */
  private async connect<T>(
    hookName: string,
    tenantId: number | null,
    handlers: HookHandler<unknown>[],
    run: (runListener: HookListenerRunner) => Promise<T>
  ): Promise<T> {
    const listeners = handlers.filter((h) => h.pluginId !== CORE_HANDLER_ID)
    if (!this.connector || listeners.length === 0) {
      return run(runWithoutConnector)
    }
    return this.connector({ hookName, tenantId, listeners }, run)
  }

  /**
   * Execute actions.
   * Runs all registered action callbacks in priority order.
   * If an action throws, the error is logged and the next action is called.
   * The promise never rejects, so callers that do not wait for it need no catch.
   * Do not await a core action inside a transaction: its plugin handlers wait for the commit.
   */
  async doAction<T>(hookName: string, data: T, context?: Record<string, unknown>): Promise<void> {
    // Not passed when absent: the context of a plugin listener comes right after the arguments
    await this.dispatchAction(hookName, data, ...(context === undefined ? [] : [context]))
  }

  /**
   * Dispatch an action hook, passing every argument to each callback.
   * Same ordering and error isolation as doAction.
   * When an argument names a tenant, plugins disabled for it are skipped.
   */
  async dispatchAction(hookName: string, ...args: unknown[]): Promise<HookDispatchResult> {
    return this.dispatchActionForTenant(findTenantId(args), hookName, ...args)
  }

  /**
   * Dispatch an action for a tenant the caller already verified. Null runs every handler.
   */
  async dispatchActionForTenant(
    tenantId: number | null,
    hookName: string,
    ...args: unknown[]
  ): Promise<HookDispatchResult> {
    const dispatch = this.runActions(tenantId, hookName, args)
    this.actionTracker?.(dispatch)
    return dispatch
  }

  private async runActions(
    tenantId: number | null,
    hookName: string,
    args: unknown[]
  ): Promise<HookDispatchResult> {
    const handlers = await this.selectHandlers(this.actions, hookName, tenantId)

    const runAll = async (runListener: HookListenerRunner): Promise<HookDispatchResult> => {
      const result: HookDispatchResult = { succeeded: 0, failed: 0 }
      for (const handler of handlers) {
        try {
          await callHandler(handler, args, runListener)
          result.succeeded++
        } catch (error) {
          result.failed++
          // Log error but continue with other actions (error isolation)
          console.error(
            `[HookRegistry] Action error in plugin "${handler.pluginId}" for hook "${hookName}":`,
            error
          )
        }
      }
      return result
    }

    try {
      return await this.connect(hookName, tenantId, handlers, runAll)
    } catch (error) {
      console.error(`[HookRegistry] Actions of hook "${hookName}" discarded:`, error)
      return { succeeded: 0, failed: handlers.length }
    }
  }

  /**
   * Execute actions without error isolation.
   * Used for boot-time structural checks that must fail hard on handler errors.
   */
  async dispatchActionStrict<T>(
    hookName: string,
    data: T,
    context?: Record<string, unknown>
  ): Promise<void> {
    const handlers = this.actions.get(hookName)
    if (!handlers || handlers.length === 0) {
      return
    }

    for (const handler of handlers) {
      const callback = handler.callback as ActionCallback<T>
      await callback(data, context)
    }
  }

  /**
   * Check if a hook has any registered handlers.
   */
  hasFilter(hookName: string): boolean {
    const handlers = this.filters.get(hookName)
    return handlers !== undefined && handlers.length > 0
  }

  /**
   * Check if an action hook has any registered handlers.
   */
  hasAction(hookName: string): boolean {
    const handlers = this.actions.get(hookName)
    return handlers !== undefined && handlers.length > 0
  }

  /**
   * Get count of handlers for a filter hook.
   */
  getFilterCount(hookName: string): number {
    return this.filters.get(hookName)?.length ?? 0
  }

  /**
   * Get count of handlers for an action hook.
   */
  getActionCount(hookName: string): number {
    return this.actions.get(hookName)?.length ?? 0
  }

  /**
   * Get all registered hook names.
   */
  getRegisteredHooks(): { filters: string[]; actions: string[] } {
    return {
      filters: Array.from(this.filters.keys()),
      actions: Array.from(this.actions.keys()),
    }
  }

  /**
   * Handlers of a hook that may run for the tenant, in order. The gate is asked once for all
   * the handlers that depend on it. When it fails, none of them runs.
   */
  private async selectHandlers(
    registry: Map<string, HookHandler<unknown>[]>,
    hookName: string,
    tenantId: number | null
  ): Promise<HookHandler<unknown>[]> {
    const handlers = registry.get(hookName) ?? []
    const gated = handlers.filter((h) => h.pluginId !== CORE_HANDLER_ID && !h.tenantless)
    if (tenantId === null || !this.tenantGate || gated.length === 0) {
      return handlers
    }

    const pluginIds = [...new Set(gated.map((h) => h.pluginId))]
    let allowed: ReadonlySet<string> | null = new Set()
    try {
      allowed = await this.tenantGate({ hookName, tenantId, pluginIds })
    } catch (error) {
      console.error(
        `[HookRegistry] Plugin handlers of hook "${hookName}" skipped, tenant check failed:`,
        error
      )
    }
    return handlers.filter(
      (h) =>
        h.pluginId === CORE_HANDLER_ID ||
        (allowed !== null && (h.tenantless || allowed.has(h.pluginId)))
    )
  }

  /**
   * Remove the matching handlers of a hook. Returns false when none matched.
   */
  private removeHandlers(
    registry: Map<string, HookHandler<unknown>[]>,
    hookName: string,
    matches: (handler: HookHandler<unknown>) => boolean
  ): boolean {
    const handlers = registry.get(hookName)
    if (!handlers) return false

    const remaining = handlers.filter((h) => !matches(h))
    if (remaining.length === handlers.length) return false

    if (remaining.length === 0) {
      registry.delete(hookName)
    } else {
      registry.set(hookName, remaining)
    }
    return true
  }

  /**
   * Sort handlers by (priority ASC, registrationOrder ASC).
   */
  private sortHandlers(handlers: HookHandler<unknown>[]): void {
    handlers.sort((a, b) => {
      if (a.priority !== b.priority) {
        return a.priority - b.priority
      }
      return a.registrationOrder - b.registrationOrder
    })
  }

  /**
   * Clear all hooks. Used for testing.
   */
  clear(): void {
    this.filters.clear()
    this.actions.clear()
    this.registrationCounter = 0
  }
}

/**
 * Global hook registry instance.
 */
export const hookRegistry = new HookRegistry()
