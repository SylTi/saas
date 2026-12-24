import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import db from '@adonisjs/lucid/services/db'
import PluginState from '#models/plugin_state'
import {
  checkRequiredFeatures,
  isMissingPluginStatesTable,
  refuseDisabledPlugin,
  resolveActivePlugin,
} from '#services/plugins/plugin_request_gate'
import { setRlsContext } from '#utils/rls_context'
import { parseDatabaseId } from '#utils/route_id'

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

    let pluginState: PluginState | null = null
    try {
      pluginState = await db.transaction(async (trx) => {
        await setRlsContext(trx, tenantId)

        return PluginState.query({ client: trx })
          .where('tenant_id', tenantId)
          .where('plugin_id', plugin.id)
          .first()
      })
    } catch (error) {
      if (isMissingPluginStatesTable(error)) {
        return refuseDisabledPlugin(ctx, plugin.id)
      }
      throw error
    }

    if (!pluginState || !pluginState.enabled) {
      return refuseDisabledPlugin(ctx, plugin.id)
    }

    ctx.plugin = { ...plugin, state: pluginState, tenantId }

    if (!(await checkRequiredFeatures(ctx, plugin, requiredFeatures))) {
      return
    }

    await next()
  }
}
