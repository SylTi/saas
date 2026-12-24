import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Run the rest of a request in one transaction, shared by the context middlewares.
 *
 * A second context middleware on the same route reuses the open transaction and only changes
 * its RLS context, so a request never holds two pooled connections.
 *
 * The router turns an exception into a response before `next()` settles, so `next()` resolves
 * even when the handler threw. The exception handler records the failure in
 * `ctx.requestFailed`, and the transaction is rolled back here. A handler that returns an
 * error response itself still commits, unless it sets `ctx.requestFailed` too.
 */
export async function runRequestTransaction(
  ctx: HttpContext,
  callback: (trx: TransactionClientContract) => Promise<void>
): Promise<void> {
  const openTransaction = ctx.tenantDb ?? ctx.authDb
  if (openTransaction) {
    return callback(openTransaction)
  }

  await db.transaction(async (trx) => {
    await callback(trx)
    if (ctx.requestFailed) {
      await trx.rollback()
    }
  })
}

declare module '@adonisjs/core/http' {
  interface HttpContext {
    /** Rolls back the request transaction. Set by the exception handler, or by a handler */
    requestFailed?: boolean
  }
}
