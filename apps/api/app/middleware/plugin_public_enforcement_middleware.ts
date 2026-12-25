import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import PluginState from '#models/plugin_state'
import {
  checkRequiredFeatures,
  isMissingPluginStatesTable,
  refuseDisabledPlugin,
  resolveActivePlugin,
} from '#services/plugins/plugin_request_gate'
import { createConcurrencyLimit } from '#utils/concurrency_limit'
import { runRequestTransaction } from '#utils/request_transaction'
import { setTenantOnlyRlsContext } from '#utils/rls_context'
import { parseDatabaseId } from '#utils/route_id'

/**
 * A public handler holds a database connection until it ends, however slow it is. Together
 * they may hold half of the default pool (10), so the other routes always have connections.
 */
const withPublicSlot = createConcurrencyLimit(5)

function resolveTenantIdHint(ctx: HttpContext): number | null {
  // A route that names its tenant is only checked against that tenant
  const routeParam = ctx.request.param('tenantId')
  if (routeParam !== undefined) {
    return parseDatabaseId(routeParam)
  }

  const headerValue = parseDatabaseId(ctx.request.header('X-Tenant-ID'))
  if (headerValue) {
    return headerValue
  }

  return parseDatabaseId(ctx.request.cookie('tenant_id'))
}

async function findPluginState(
  trx: TransactionClientContract,
  tenantId: number,
  pluginId: string
): Promise<PluginState | null> {
  try {
    return await PluginState.query({ client: trx })
      .where('tenant_id', tenantId)
      .where('plugin_id', pluginId)
      .first()
  } catch (error) {
    if (isMissingPluginStatesTable(error)) {
      return null
    }
    throw error
  }
}

export default class PluginPublicEnforcementMiddleware {
  async handle(
    ctx: HttpContext,
    next: NextFn,
    options: { guards?: string[]; requiredFeatures?: string[]; tenantless?: boolean } = {}
  ): Promise<void> {
    const plugin = resolveActivePlugin(ctx, options.guards?.[0])
    if (!plugin) {
      return
    }

    const requiredFeatures = options.requiredFeatures ?? []
    if (options.tenantless && requiredFeatures.length === 0) {
      ctx.plugin = plugin
      return next()
    }

    const tenantId = resolveTenantIdHint(ctx)
    if (!tenantId) {
      return ctx.response.badRequest({
        error: 'TenantRequired',
        message:
          requiredFeatures.length > 0
            ? 'tenantId route parameter is required for public plugin feature checks'
            : 'A valid tenant is required for this public plugin route',
      })
    }

    // Same transaction as a private route, bound to the tenant without an acting user
    await withPublicSlot(() =>
      runRequestTransaction(ctx, async (trx) => {
        await setTenantOnlyRlsContext(trx, tenantId)

        const pluginState = await findPluginState(trx, tenantId, plugin.id)
        if (!pluginState?.enabled) {
          return refuseDisabledPlugin(ctx, plugin.id)
        }

        ctx.plugin = { ...plugin, state: pluginState, tenantId }
        if (!(await checkRequiredFeatures(ctx, plugin, requiredFeatures))) {
          return
        }

        ctx.tenantDb = trx
        await next()
      })
    )
  }
}
