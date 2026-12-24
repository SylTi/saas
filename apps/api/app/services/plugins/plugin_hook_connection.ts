/**
 * Plugin Hook Connection
 *
 * Gives plugin listeners their database client. The caller of a hook waits with its connection
 * for the listeners: if each of them took another one, as many callers as the pool has
 * connections would wait for each other. So the listeners share the connection of the caller,
 * each in its own savepoint.
 */

import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { HookConnector, HookListenerRunner } from '@saas/plugins-core'
import { createConcurrencyLimit } from '#utils/concurrency_limit'
import { setTenantOnlyRlsContext } from '#utils/rls_context'
import {
  currentTenantTransaction,
  runDetachedFromRequest,
  runInTenantSavepoint,
  runOnTenantTransaction,
} from '#utils/rls_transaction'
import type { TenantContext } from './facades/context.js'
import { pluginCapabilityService } from './plugin_capability_service.js'
import { detachActionHandler, isDetachedAction } from './plugin_hook_capabilities.js'

/**
 * Dispatches that hold a connection of their own at the same time. A listener that ignores its
 * client opens a second one: without a limit, those would exhaust the pool of 10.
 */
const MAX_OWN_TRANSACTIONS = 3
const limitOwnTransactions = createConcurrencyLimit(MAX_OWN_TRANSACTIONS)

/** Dispatches in progress on the transaction of a plugin route or job */
const pendingDispatches = new WeakMap<object, Set<Promise<unknown>>>()

type Listener = Parameters<HookListenerRunner>[0]

/** The core cannot tell for which tenant a tenantless listener is going to work */
function takesClient({ pluginId, tenantless }: Listener): boolean {
  return !tenantless && pluginCapabilityService.canAccessDatabase(pluginId)
}

/**
 * Core actions reach their listeners after the commit, when there is no caller left: those
 * share one short transaction per dispatch. It commits after the last listener.
 */
export const connectListeners: HookConnector = async ({ hookName, tenantId, listeners }, run) => {
  const createRunner = (parent?: TransactionClientContract): HookListenerRunner => {
    return async <T>(listener: Listener, call: Parameters<HookListenerRunner>[1]): Promise<T> => {
      const work = async (): Promise<unknown> =>
        parent && tenantId !== null && takesClient(listener)
          ? runInTenantSavepoint(parent, tenantId, (tenantDb) => call({ tenantDb }))
          : call({})
      // Around the savepoint: it is rolled back before the error of a core action is only logged
      return (await detachActionHandler(listener.pluginId, hookName, work as never)({})) as T
    }
  }

  if (tenantId === null) {
    return run(createRunner())
  }
  if (!isDetachedAction(hookName)) {
    return run(createRunner(currentTenantTransaction(tenantId)))
  }
  // The tenant gate has already waited for the commit
  return listeners.some(takesClient)
    ? runInOwnTransaction(tenantId, (trx) => run(createRunner(trx)))
    : run(createRunner())
}

/** A transaction of its own, bound to the tenant without an acting user */
async function runInOwnTransaction<T>(
  tenantId: number,
  callback: (trx: TransactionClientContract) => Promise<T>
): Promise<T> {
  return limitOwnTransactions(() =>
    runDetachedFromRequest(() =>
      db.transaction(async (trx) => {
        await setTenantOnlyRlsContext(trx, tenantId)
        return callback(trx)
      })
    )
  )
}

/**
 * Run a dispatch of a plugin on the connection of its route or job. A dispatch made after the
 * end of the request, by a streamed answer for example, gets a transaction of its own.
 */
export async function dispatchForTenant<T>(
  { tenantId, tenantDb }: Pick<TenantContext, 'tenantId' | 'tenantDb'>,
  dispatch: () => Promise<T>
): Promise<T> {
  const caller = tenantDb as TransactionClientContract
  if (caller.isCompleted) {
    return runInOwnTransaction(tenantId, (trx) => runOnTenantTransaction(trx, tenantId, dispatch))
  }

  const running = runOnTenantTransaction(caller, tenantId, dispatch)
  const pending = pendingDispatches.get(caller) ?? new Set()
  pendingDispatches.set(caller, pending.add(running))
  return running
}

/**
 * Wait for the dispatches a plugin did not await. Call it before the transaction commits: it
 * would otherwise commit half of the work of a listener.
 */
export async function settleDispatches(tenantDb: object | undefined): Promise<void> {
  const pending = tenantDb && pendingDispatches.get(tenantDb)
  while (pending && pending.size > 0) {
    const running = [...pending]
    pending.clear()
    await Promise.allSettled(running)
  }
}
