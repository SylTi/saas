import { HttpContext } from '@adonisjs/core/http'
import type { PluginHttpContext } from '@saas/plugins-core'
import { StaleFacadeUsageError } from '@saas/plugins-core'
import { currentTenantTransaction } from '#utils/rls_transaction'

export type TenantContext = { tenantId: number; tenantDb: unknown; userId: number | null }

const requestTokenByContext = new WeakMap<object, string>()

function getContextToken(ctx: object): string {
  const existing = requestTokenByContext.get(ctx)
  if (existing) {
    return existing
  }

  const token = `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  requestTokenByContext.set(ctx, token)
  return token
}

export function assertFreshContext(pluginId: string, boundContext: PluginHttpContext): void {
  const activeContext = HttpContext.get()
  if (!activeContext) {
    return
  }

  const activeRef = activeContext as unknown as object
  const boundRef = boundContext as unknown as object
  if (activeRef !== boundRef) {
    throw new StaleFacadeUsageError(pluginId, getContextToken(boundRef), getContextToken(activeRef))
  }
}

/**
 * Whether the request came through a public route that acts for a tenant. A visitor who is
 * signed in is still not known to be a member of that tenant, so there is no acting user.
 */
export function isPublicTenantContext(ctx: PluginHttpContext): boolean {
  return !ctx.tenant && ctx.plugin?.tenantId !== undefined
}

export function getTenantContext(ctx: PluginHttpContext): TenantContext | null {
  const isPublic = isPublicTenantContext(ctx)
  const tenantId = isPublic ? ctx.plugin?.tenantId : ctx.tenant?.id
  const tenantDb = ctx.tenantDb
  if (!tenantId || !tenantDb) {
    return null
  }

  return {
    tenantId,
    // Inside a nested transaction of the plugin, the one of the request would wait for its end
    tenantDb: currentTenantTransaction(tenantId) ?? tenantDb,
    userId: isPublic ? null : (ctx.auth?.user?.id ?? null),
  }
}

/**
 * Tenant context of the request, or null outside a tenant.
 */
export function readTenantContext(
  pluginId: string,
  boundContext: PluginHttpContext
): TenantContext | null {
  assertFreshContext(pluginId, boundContext)
  return getTenantContext(boundContext)
}

export function requireTenantContext(boundContext: PluginHttpContext): TenantContext {
  const tenantContext = getTenantContext(boundContext)
  if (!tenantContext) {
    throw new Error('Tenant context is required')
  }
  return tenantContext
}
