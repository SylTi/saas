import { isDeepStrictEqual } from 'node:util'
import type { HttpContext } from '@adonisjs/core/http'
import { pluginRegistry, type PluginRuntimeState } from '@saas/plugins-core'
import PluginState from '#models/plugin_state'
import { updatePluginConfigValidator, validatePluginConfigSize } from '#validators/plugin'
import { TENANT_ROLES } from '#constants/roles'
import { redactSensitiveConfig, restoreRedactedConfig } from '#services/plugins/config_redaction'
import { pluginEnablement } from '#services/plugins/plugin_enablement'
import { AuditContext } from '#services/audit_context'
import { AUDIT_EVENT_TYPES } from '@saas/shared'

/**
 * Check if user has plugin management permission.
 * Only owner and admin roles can manage plugins.
 */
function canManagePlugins(role: string): boolean {
  return role === TENANT_ROLES.OWNER || role === TENANT_ROLES.ADMIN
}

/**
 * Refuse the request of a tenant member who can't manage plugins.
 *
 * @returns true once the request is refused
 */
function refuseUnlessManager({ tenant, response }: HttpContext): boolean {
  if (canManagePlugins(tenant!.membership.role)) {
    return false
  }

  response.forbidden({
    error: 'Forbidden',
    message: 'Only tenant owners and admins can manage plugins',
  })
  return true
}

/**
 * Get a registered plugin, or null once the request is answered with 404.
 */
function findPlugin(
  response: HttpContext['response'],
  pluginId: string
): PluginRuntimeState | null {
  const plugin = pluginRegistry.get(pluginId)
  if (!plugin) {
    response.notFound({
      error: 'PluginNotFound',
      message: `Plugin "${pluginId}" is not registered`,
    })
    return null
  }
  return plugin
}

/**
 * Refuse to enable or disable a plugin that a subscription tier includes: the tier of the tenant
 * decides whether it is enabled.
 *
 * @returns true once the request is refused
 */
async function refuseIfTierGated(
  { tenant, tenantDb, response }: HttpContext,
  pluginId: string
): Promise<boolean> {
  const { tierGated } = await pluginEnablement.readOne(tenantDb!, tenant!.id, pluginId)
  if (!tierGated) {
    return false
  }

  response.conflict({
    error: 'PluginManagedByPlan',
    message: `Plugin "${pluginId}" comes with subscription plans: the plan of this workspace decides whether it is enabled`,
  })
  return true
}

/**
 * The state of a plugin for the tenant, locked: the whole config is written back, and a key
 * rotation in between would be undone. A tier enables a plugin without a state: one is created
 * then, to keep its config. Its enabled column only counts if no tier includes the plugin anymore.
 */
async function lockConfigState(
  { tenant, tenantDb }: HttpContext,
  pluginId: string
): Promise<PluginState | null> {
  const lock = () =>
    PluginState.query({ client: tenantDb })
      .where('tenant_id', tenant!.id)
      .where('plugin_id', pluginId)
      .forUpdate()
      .first()

  const state = await lock()
  const plugin = pluginRegistry.get(pluginId)
  if (state || !plugin) {
    return state
  }
  const { enabled } = await pluginEnablement.readOne(tenantDb!, tenant!.id, pluginId)
  if (!enabled) {
    return null
  }
  // A concurrent request may create it first
  await tenantDb!.rawQuery(
    `
    INSERT INTO plugin_states (tenant_id, plugin_id, version, enabled)
    VALUES (?, ?, ?, false)
    ON CONFLICT (tenant_id, plugin_id) DO NOTHING
    `,
    [tenant!.id, pluginId, plugin.manifest.version]
  )
  return lock()
}

/**
 * Top-level config keys whose value changed. Values stay out of the audit log.
 */
function getChangedKeys(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  return [...keys].filter((key) => !isDeepStrictEqual(before[key], after[key])).sort()
}

/**
 * Plugin management (enable, disable and configure plugins per tenant).
 */
export default class PluginsController {
  // List available plugins
  async index({ response }: HttpContext): Promise<void> {
    const plugins = pluginRegistry.getAll()
    const data = plugins.map((p: PluginRuntimeState) => ({
      pluginId: p.manifest.pluginId,
      displayName: p.manifest.displayName,
      description: p.manifest.description,
      version: p.manifest.version,
      tier: p.manifest.tier,
      status: p.status,
    }))
    return response.json({ data })
  }

  // Get plugin status for current tenant
  async status({ params, tenant, tenantDb, response }: HttpContext): Promise<void> {
    const pluginId = params.pluginId

    const plugin = findPlugin(response, pluginId)
    if (!plugin) {
      return
    }

    // Get tenant-specific state
    const state = await PluginState.query({ client: tenantDb })
      .where('tenant_id', tenant!.id)
      .where('plugin_id', pluginId)
      .first()
    const { enabled, tierGated } = await pluginEnablement.readOne(tenantDb!, tenant!.id, pluginId)

    const canViewConfig = canManagePlugins(tenant!.membership.role)
    return response.json({
      data: {
        pluginId,
        enabled,
        managedByPlan: tierGated,
        version: plugin.manifest.version,
        installedAt: state?.installedAt,
        config: canViewConfig ? redactSensitiveConfig(state?.config) : undefined,
      },
    })
  }

  // Enable plugin for tenant (requires owner/admin role)
  async enable(ctx: HttpContext): Promise<void> {
    const { params, tenant, tenantDb, response } = ctx

    if (refuseUnlessManager(ctx)) {
      return
    }

    const pluginId = params.pluginId

    const plugin = findPlugin(response, pluginId)
    if (!plugin) {
      return
    }

    // Check if plugin is active
    if (plugin.status !== 'active') {
      return response.badRequest({
        error: 'PluginNotActive',
        message: `Plugin "${pluginId}" is not active (status: ${plugin.status})`,
      })
    }

    if (await refuseIfTierGated(ctx, pluginId)) {
      return
    }

    // Upsert plugin state
    const now = new Date()
    await tenantDb!.rawQuery(
      `
      INSERT INTO plugin_states (tenant_id, plugin_id, version, enabled, installed_at, updated_at)
      VALUES (?, ?, ?, true, ?, ?)
      ON CONFLICT (tenant_id, plugin_id) DO UPDATE SET
        enabled = true,
        version = EXCLUDED.version,
        updated_at = EXCLUDED.updated_at
      `,
      [tenant!.id, pluginId, plugin.manifest.version, now, now]
    )
    new AuditContext(ctx).emitForTenant(
      AUDIT_EVENT_TYPES.PLUGIN_ENABLE,
      tenant!.id,
      { type: 'plugin', id: pluginId },
      { version: plugin.manifest.version }
    )

    return response.json({
      data: {
        pluginId,
        enabled: true,
        message: `Plugin "${pluginId}" enabled successfully`,
      },
    })
  }

  // Disable plugin for tenant (requires owner/admin role)
  async disable(ctx: HttpContext): Promise<void> {
    const { params, tenant, tenantDb, response } = ctx

    if (refuseUnlessManager(ctx)) {
      return
    }

    const pluginId = params.pluginId

    const plugin = findPlugin(response, pluginId)
    if (!plugin) {
      return
    }

    if (await refuseIfTierGated(ctx, pluginId)) {
      return
    }

    // Update plugin state
    const [disabledCount] = await PluginState.query({ client: tenantDb })
      .where('tenant_id', tenant!.id)
      .where('plugin_id', pluginId)
      .update({ enabled: false, updatedAt: new Date() })
    if (disabledCount) {
      new AuditContext(ctx).emitForTenant(AUDIT_EVENT_TYPES.PLUGIN_DISABLE, tenant!.id, {
        type: 'plugin',
        id: pluginId,
      })
    }

    return response.json({
      data: {
        pluginId,
        enabled: false,
        message: `Plugin "${pluginId}" disabled successfully`,
      },
    })
  }

  // Update plugin config (requires owner/admin role)
  async updateConfig(ctx: HttpContext): Promise<void> {
    const { params, request, tenant, tenantDb, response } = ctx

    if (refuseUnlessManager(ctx)) {
      return
    }

    const pluginId = params.pluginId

    // Only the body is config: by default the query string, route params, headers and cookies are
    // merged in, and this validator keeps unknown properties
    const payload = await request.validateUsing(updatePluginConfigValidator, {
      data: request.body(),
    })

    const state = await lockConfigState(ctx, pluginId)

    if (!state) {
      return response.notFound({
        error: 'PluginNotInstalled',
        message: `Plugin "${pluginId}" is not installed for this tenant`,
      })
    }

    // Secrets are redacted on read: put the stored values back when they are sent unchanged
    const previousConfig = state.config ?? {}
    let config: Record<string, unknown>
    try {
      config = restoreRedactedConfig(payload, previousConfig)
      // Enforce size limits to prevent abuse
      validatePluginConfigSize(config)
    } catch (error) {
      return response.unprocessableEntity({
        error: 'ValidationError',
        message: error instanceof Error ? error.message : 'Config size exceeds limit',
      })
    }

    // Update config
    state.config = config
    state.updatedAt = new Date() as unknown as import('luxon').DateTime
    await state.useTransaction(tenantDb!).save()
    new AuditContext(ctx).emitForTenant(
      AUDIT_EVENT_TYPES.PLUGIN_CONFIG_UPDATE,
      tenant!.id,
      { type: 'plugin', id: pluginId },
      { changedKeys: getChangedKeys(previousConfig, config) }
    )

    return response.json({
      data: {
        pluginId,
        config: redactSensitiveConfig(state.config),
        message: 'Plugin config updated successfully',
      },
    })
  }
}
