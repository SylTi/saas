import { AsyncLocalStorage } from 'node:async_hooks'
import { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { trackBackgroundWork } from '#utils/background_work'

interface RlsScope {
  /** Transaction of the innermost runInRlsTransaction() call */
  trx?: TransactionClientContract
  /** Transaction whose commit makes that work visible to other connections */
  root?: TransactionClientContract
  /** True for work that must not join the transaction of the HTTP request */
  detached: boolean
  /** Tenant that `trx` is bound to, when plugin hooks may use it */
  tenantId?: number
}

const rlsScope = new AsyncLocalStorage<RlsScope>()

/**
 * A finished transaction is ignored: work that outlives the request falls back to the pool.
 */
function ifOpen(trx: TransactionClientContract | undefined): TransactionClientContract | undefined {
  return trx && !trx.isCompleted ? trx : undefined
}

function requestTransaction(): TransactionClientContract | undefined {
  const ctx = HttpContext.get()
  // Prefer tenantDb (has both user_id and tenant_id) over authDb (user_id only)
  return ifOpen(ctx?.tenantDb) ?? ifOpen(ctx?.authDb)
}

/**
 * The transaction that carries the RLS context of the running code: the innermost
 * runInRlsTransaction() call, otherwise the one opened by a context middleware.
 * Detached work never gets the transaction of the request.
 */
export function currentRlsTransaction(): TransactionClientContract | undefined {
  const scope = rlsScope.getStore()
  return ifOpen(scope?.trx) ?? (scope?.detached ? undefined : requestTransaction())
}

/**
 * The outermost open transaction of the running code.
 */
function outermostTransaction(): TransactionClientContract | undefined {
  return ifOpen(rlsScope.getStore()?.root) ?? currentRlsTransaction()
}

/**
 * The open transaction the running code shares with plugin hooks of this tenant: the one of
 * runOnTenantTransaction() or, in a request, `ctx.tenantDb`. Reading through it changes no RLS
 * context, so it is safe even for a plugin that does not await its dispatch.
 */
export function currentTenantTransaction(tenantId: number): TransactionClientContract | undefined {
  const trx = currentRlsTransaction()
  const scope = rlsScope.getStore()
  if (trx && trx === scope?.trx) {
    return scope.tenantId === tenantId ? trx : undefined
  }

  const ctx = HttpContext.get()
  const requestTenantId = ctx?.tenant?.id ?? ctx?.plugin?.tenantId
  return trx && trx === ctx?.tenantDb && requestTenantId === tenantId ? trx : undefined
}

/**
 * Run a callback on an open transaction that is already bound to the tenant, so that the core
 * services and hooks it calls use this connection.
 *
 * @param outer - The transaction `trx` is nested in, for when the running code does not know it
 */
export function runOnTenantTransaction<T>(
  trx: TransactionClientContract,
  tenantId: number,
  callback: () => T,
  outer: TransactionClientContract = trx
): T {
  const scope = rlsScope.getStore()
  const root = outermostTransaction() ?? outer
  return rlsScope.run({ trx, root, detached: scope?.detached ?? false, tenantId }, callback)
}

/**
 * Let the core follow the nested transactions a plugin opens on its client. Savepoints with the
 * same parent wait for each other: a core service or hook that is called inside one must nest
 * in it, not in the parent, or neither would finish. Only works with the callback form.
 */
export function followNestedTransactions(trx: TransactionClientContract, tenantId: number): void {
  const open = trx.transaction.bind(trx) as (
    callback?: unknown,
    options?: unknown
  ) => Promise<unknown>
  const follow = (callback?: unknown, options?: unknown): Promise<unknown> => {
    if (typeof callback !== 'function') {
      return open(callback, options)
    }
    return open(
      (nested: TransactionClientContract) =>
        runInNestedTransaction(nested, trx, tenantId, async () => callback(nested)),
      options
    )
  }
  trx.transaction = follow as TransactionClientContract['transaction']
}

/**
 * Run a callback on a transaction nested in `outer`, and wait for the dispatches it did not
 * await: they would otherwise lose their savepoint when this one is released.
 */
async function runInNestedTransaction<T>(
  nested: TransactionClientContract,
  outer: TransactionClientContract,
  tenantId: number,
  callback: () => Promise<T>
): Promise<T> {
  followNestedTransactions(nested, tenantId)
  const result = await runOnTenantTransaction(nested, tenantId, callback, outer)
  await settleDispatches(nested)
  return result
}

/** Hook dispatches of plugins in progress on a transaction */
const pendingDispatches = new WeakMap<object, Set<Promise<unknown>>>()

export function trackDispatch(trx: TransactionClientContract, running: Promise<unknown>): void {
  const pending = pendingDispatches.get(trx) ?? new Set()
  pendingDispatches.set(trx, pending.add(running))
}

/**
 * Wait for the dispatches a plugin did not await. Call it before the transaction commits: it
 * would otherwise commit half of the work of a listener.
 */
export async function settleDispatches(trx: object | undefined): Promise<void> {
  const pending = trx && pendingDispatches.get(trx)
  while (pending && pending.size > 0) {
    const running = [...pending]
    pending.clear()
    await Promise.allSettled(running)
  }
}

/**
 * Run a callback in a savepoint of a transaction that is bound to the tenant. When it throws,
 * or leaves a failed query behind, only its own work is undone and this rejects.
 */
export async function runInTenantSavepoint<T>(
  parent: TransactionClientContract,
  tenantId: number,
  callback: (trx: TransactionClientContract) => Promise<T>
): Promise<T> {
  return runInSavepoint(parent, (trx) =>
    runInNestedTransaction(trx, parent, tenantId, () => callback(trx))
  )
}

/**
 * Run a callback in a savepoint, then put the RLS context back. That query also fails when a
 * failed one was ignored, which rolls back to the savepoint instead of leaving the whole
 * transaction aborted.
 */
async function runInSavepoint<T>(
  parent: TransactionClientContract,
  callback: (trx: TransactionClientContract) => Promise<T>
): Promise<T> {
  return parent.transaction(async (trx) => {
    const previous = await readRlsSettings(trx)
    const result = await callback(trx)
    await restoreRlsSettings(trx, previous)
    return result
  })
}

/**
 * Run a callback in a transaction whose RLS context is set by `applyContext`.
 *
 * When a transaction is already open for the running code, a savepoint of it is used instead
 * of a second pooled connection: a request that holds one connection while waiting for
 * another blocks every request once the pool is exhausted. The previous RLS context is put
 * back afterwards; on error, rolling back to the savepoint restores it.
 *
 * The connection is shared, so the callback must be awaited before the caller runs other
 * queries. Fire-and-forget work must go through runDetachedFromRequest(), or through
 * runAfterTransaction() when it reads what the request wrote.
 */
export async function runInRlsTransaction<T>(
  applyContext: (trx: TransactionClientContract) => Promise<void>,
  callback: (trx: TransactionClientContract) => Promise<T>
): Promise<T> {
  const scope = rlsScope.getStore()
  const detached = scope?.detached ?? false
  const parent = currentRlsTransaction()

  if (!parent) {
    return db.transaction(async (trx) => {
      await applyContext(trx)
      return rlsScope.run({ trx, root: trx, detached }, () => callback(trx))
    })
  }

  const root = outermostTransaction()
  return runInSavepoint(parent, async (trx) => {
    await applyContext(trx)
    return rlsScope.run({ trx, root, detached }, () => callback(trx))
  })
}

/**
 * Run fire-and-forget work (event subscribers, action hooks) started by a request.
 *
 * Its runInRlsTransaction() calls use their own connection. They would otherwise change the
 * RLS context while the request is still running queries, and be rolled back with it.
 */
export function runDetachedFromRequest<T>(callback: () => T): T {
  return rlsScope.run({ detached: true }, callback)
}

/**
 * Run fire-and-forget work once the data it is about is committed.
 *
 * Detached work uses its own connection, which cannot see the uncommitted rows of the
 * request that started it. Without an open transaction the work starts immediately and its
 * result is returned; otherwise nobody waits for it, so it must handle its own errors.
 *
 * @param options.evenOnRollback - Also run the work when the transaction is rolled back
 */
export function runAfterTransaction<T>(
  work: () => T,
  options: { evenOnRollback?: boolean } = {}
): T | undefined {
  const trx = outermostTransaction()
  if (!trx) {
    return runDetachedFromRequest(work)
  }

  const start = (): void => {
    trackBackgroundWork(runDetachedFromRequest(work))
  }
  trx.after('commit', start)
  if (options.evenOnRollback) {
    trx.after('rollback', start)
  }
  return undefined
}

/**
 * Wait for the open transaction to end. Resolves to false when it is rolled back, and to true
 * at once without an open transaction. Never await it from the code that runs in the
 * transaction: neither would finish.
 */
export async function waitForCommit(): Promise<boolean> {
  const trx = outermostTransaction()
  if (!trx) {
    return true
  }

  return new Promise((resolve) => {
    trx.after('commit', () => resolve(true))
    trx.after('rollback', () => resolve(false))
  })
}

interface RlsSettings {
  user_id: string | null
  tenant_id: string | null
}

async function readRlsSettings(trx: TransactionClientContract): Promise<RlsSettings> {
  const result = await trx.rawQuery<{ rows: RlsSettings[] }>(
    "SELECT current_setting('app.user_id', true) AS user_id, current_setting('app.tenant_id', true) AS tenant_id"
  )
  return result.rows[0]
}

async function restoreRlsSettings(
  trx: TransactionClientContract,
  settings: RlsSettings
): Promise<void> {
  // An empty value means "no context", like a setting that was never set
  await trx.rawQuery(
    "SELECT set_config('app.user_id', ?, true), set_config('app.tenant_id', ?, true)",
    [settings.user_id ?? '', settings.tenant_id ?? '']
  )
}
