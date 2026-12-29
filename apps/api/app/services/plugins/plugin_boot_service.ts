/**
 * Plugin Boot Service
 *
 * Boot-time reconciliation of plugins.
 * Handles plugin discovery, validation, capability granting, and quarantine.
 *
 * CRITICAL: Plugin failures are isolated - one plugin failing does not crash the app.
 * An error that escapes boot() stops the API, so only failures of the plugin system
 * itself may escape (schema behind, main-app missing or broken in production, a declared
 * plugin table not scoped as declared in production).
 *
 * boot() writes to the console: the logger service only exists once the app has booted.
 */

import logger from '@adonisjs/core/services/logger'
import type { PluginManifest } from '@saas/plugins-core'
import {
  pluginRegistry,
  capabilityEnforcer,
  hookRegistry,
  designRegistry,
  getRequiredHookCapability,
} from '@saas/plugins-core'
import { loadAllPluginManifests } from '@saas/config/plugins/server'
import { pluginSchemaChecker } from './plugin_schema_checker.js'
import { findUnscopedPluginTables } from './plugin_table_checker.js'
import { pluginRouteMounter } from './plugin_route_mounter.js'
import { pluginAbilityRegistry } from './plugin_ability_registry.js'
import { connectListeners } from './plugin_hook_connection.js'
import { allowEnabledPlugins } from './plugin_hook_tenant_gate.js'
import { pluginJobRegistry } from './plugin_job_registry.js'
import {
  getNavValidationContexts,
  registerMainAppDesign,
  validateFullNavPipeline,
} from './plugin_design_boot.js'
import {
  RESOURCES_HOOK,
  isServerTier,
  registerAuthzResolver,
  registerHooks,
  type ResourceFailure,
} from './plugin_module_registration.js'
import { resourceProviderRegistry } from './resource_provider_registry.js'
import { namespaceRegistry } from '#services/authz/namespace_registry'
import {
  purchaseHandlerRegistry,
  refundHandlerRegistry,
} from '#services/plugin_purchases/purchase_handler_registry'
import { auditEventEmitter } from '#services/audit_event_emitter'
import { AUDIT_EVENT_TYPES } from '@saas/shared'
import { importOptional } from '#utils/optional_import'
import { isSafeMode } from '#utils/safe_mode'

/**
 * Check if running in production mode.
 * In production, spec requirements are strictly enforced.
 */
function isProduction(): boolean {
  return process.env.NODE_ENV === 'production'
}

const TIER_C_RUNTIME_CORE_CAPABILITIES = new Set<string>([
  'core:service:users:read',
  'core:service:resources:read',
  'core:service:permissions:manage',
  'core:service:notifications:send',
  'core:hooks:define',
])

function isTierCRuntimeCoreCapability(capability: string): boolean {
  return TIER_C_RUNTIME_CORE_CAPABILITIES.has(capability)
}

type QuarantinedPlugin = { pluginId: string; error: string }

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Plugin boot result.
 */
export interface PluginBootResult {
  success: boolean
  total: number
  active: string[]
  quarantined: QuarantinedPlugin[]
  disabled: string[]
  warnings: string[]
}

/**
 * Plugin Boot Service.
 */
export default class PluginBootService {
  /** 'app:boot' payload of the last boot. mountRoutes() moves the plugins it quarantines. */
  private appBootPayload: Pick<PluginBootResult, 'active' | 'quarantined'> | null = null

  /**
   * Boot all registered plugins.
   * This is called during application startup.
   *
   * @throws {PluginSchemaMismatchError} If any plugin schema is behind (FATAL)
   */
  async boot(): Promise<PluginBootResult> {
    const result: PluginBootResult = {
      success: true,
      total: 0,
      active: [],
      quarantined: [],
      disabled: [],
      warnings: [],
    }

    // Check safe mode
    if (isSafeMode()) {
      console.log('[PluginBootService] SAFE MODE: Skipping main-app design registration')
      result.warnings.push('Running in safe mode - default design will be used')
    }

    // 1. Load all manifests
    console.log('[PluginBootService] Loading plugin manifests...')
    const manifests = await loadAllPluginManifests()
    result.total = manifests.size

    if (manifests.size === 0) {
      console.log('[PluginBootService] No plugins found')
      this.appBootPayload = { active: [], quarantined: [] }
      return result
    }

    // 1.5. Separate main-app plugins from others
    const mainAppManifests: PluginManifest[] = []
    const otherManifests: PluginManifest[] = []

    for (const [, manifest] of manifests) {
      if (manifest.tier === 'main-app') {
        mainAppManifests.push(manifest)
      } else {
        otherManifests.push(manifest)
      }
    }

    // Validate exactly one main-app exists (unless in safe mode)
    if (!isSafeMode()) {
      if (mainAppManifests.length === 0) {
        const message = 'No main-app plugin found. Application will use default design.'
        if (isProduction()) {
          // In production, main-app is required per spec section 1.2
          console.error(`[PluginBootService] FATAL: ${message}`)
          throw new Error(message)
        } else {
          // In development/test, allow fallback with warning
          console.warn(`[PluginBootService] ${message}`)
          result.warnings.push(message)
        }
      } else if (mainAppManifests.length > 1) {
        const error = `Multiple main-app plugins found: ${mainAppManifests.map((m) => m.pluginId).join(', ')}. Only one is allowed.`
        console.error(`[PluginBootService] FATAL: ${error}`)
        throw new Error(error)
      }
    }

    // 2. Register all plugins (main-app FIRST to ensure design is available)
    console.log('[PluginBootService] Registering plugins...')
    const registeredManifests = [
      ...(await this.registerMainApp(mainAppManifests, result)),
      ...this.registerOthers(otherManifests, result),
    ]

    // 3. Check schema compatibility (FATAL on mismatch, skipped in test mode)
    const isTestEnv = process.env.NODE_ENV === 'test'
    if (isTestEnv) {
      console.log('[PluginBootService] Skipping schema compatibility check in test mode')
    } else {
      console.log('[PluginBootService] Checking schema compatibility...')
      const pluginsWithMigrations = registeredManifests.filter(
        (m) => isServerTier(m) && m.migrations
      )
      await pluginSchemaChecker.checkCompatibility(pluginsWithMigrations)
    }

    // 3.5 Check that declared plugin tables are tenant- or platform-scoped (FATAL in production)
    console.log('[PluginBootService] Checking plugin tables are scoped...')
    await this.checkPluginTables(registeredManifests, result)

    // 4. Tier C enterprise dependency check
    console.log('[PluginBootService] Checking Tier C enterprise dependencies...')
    await this.checkEnterpriseRequirements(registeredManifests, result)

    // 5. Grant capabilities
    console.log('[PluginBootService] Granting capabilities...')
    await this.forEachHealthy(registeredManifests, result, (manifest) =>
      this.grantCapabilities(manifest)
    )

    // 6. Register hooks
    console.log('[PluginBootService] Registering hooks...')
    hookRegistry.setTenantGate(allowEnabledPlugins)
    hookRegistry.setConnector(connectListeners)
    const resourceFailures: ResourceFailure[] = []
    await this.forEachHealthy(registeredManifests, result, (manifest) =>
      registerHooks(manifest, resourceFailures)
    )

    // 7. Register resource providers. Plugin handlers report their failures (including
    // type collisions) instead of throwing, so only a core handler can still throw here.
    console.log('[PluginBootService] Registering resource providers...')
    resourceProviderRegistry.clear()
    try {
      await hookRegistry.dispatchActionStrict(RESOURCES_HOOK, {
        registry: resourceProviderRegistry,
      })
    } catch (error) {
      throw new Error(`Resource provider registration failed: ${toErrorMessage(error)}`)
    }
    for (const { pluginId, error } of resourceFailures) {
      this.quarantine(pluginId, error, result.quarantined)
    }

    // 8. Register authz resolvers (Tier B/C/main-app)
    console.log('[PluginBootService] Registering authz resolvers...')
    await this.forEachHealthy(
      registeredManifests.filter(isServerTier),
      result,
      registerAuthzResolver
    )

    // 8.5 Validate full navigation pipeline with hooks (spec §5.3)
    // This catches collisions that only appear after hooks are applied. A plugin that
    // causes one is quarantined; a collision without any plugin hook is boot-fatal.
    if (!isSafeMode() && designRegistry.has()) {
      console.log('[PluginBootService] Validating full navigation pipeline with hooks...')
      try {
        await this.validateNavigation(registeredManifests, result)
        console.log('[PluginBootService] Full navigation pipeline validation passed')
      } catch (error) {
        const errorMessage = toErrorMessage(error)
        console.error(`[PluginBootService] FATAL: Full nav pipeline collision: ${errorMessage}`)
        // Boot-fatal in ALL environments per spec §5.3
        throw new Error(`Navigation collision detected (boot-fatal): ${errorMessage}`)
      }
    }

    // 9. Mark plugins as active (route mounting happens in preload phase)
    // Note: Route mounting is deferred to start/plugin_routes_mount.ts preload
    // because it requires named middleware from kernel.ts which isn't loaded yet during boot
    console.log(
      '[PluginBootService] Marking plugins as active (routes will be mounted in preload)...'
    )

    // 10. Mark remaining plugins as active
    for (const manifest of registeredManifests) {
      const plugin = pluginRegistry.get(manifest.pluginId)
      if (plugin?.status !== 'quarantined') {
        pluginRegistry.setStatus(manifest.pluginId, 'active')
        result.active.push(manifest.pluginId)
      }
    }

    // 11. Emit boot events
    await this.emitBootEvents(result)

    console.log(
      `[PluginBootService] Boot complete: ${result.active.length} active, ${result.quarantined.length} quarantined`
    )

    this.appBootPayload = { active: [...result.active], quarantined: [...result.quarantined] }
    return result
  }

  /**
   * Register the main-app plugin and its design.
   *
   * @throws Error if it fails in production
   */
  private async registerMainApp(
    manifests: PluginManifest[],
    result: PluginBootResult
  ): Promise<PluginManifest[]> {
    const registeredManifests: PluginManifest[] = []

    for (const manifest of manifests) {
      if (isSafeMode()) {
        result.disabled.push(manifest.pluginId)
        continue
      }

      try {
        const regResult = pluginRegistry.register(manifest)
        if (!regResult.success) {
          const errorMsg = regResult.errors.join('; ')

          // In production, main-app registration failure is boot-fatal per spec §1.2
          if (isProduction()) {
            console.error(`[PluginBootService] FATAL: main-app registration failed: ${errorMsg}`)
            throw new Error(`main-app registration failed: ${errorMsg}`)
          }

          // Non-production: quarantine and continue
          result.quarantined.push({
            pluginId: manifest.pluginId,
            error: errorMsg,
          })
          continue
        }

        // Register design immediately after successful registration
        // This MUST succeed before adding to registeredManifests
        await registerMainAppDesign(manifest)

        // Only add to registered list AFTER design registration succeeds
        registeredManifests.push(manifest)
      } catch (error) {
        const errorMessage = toErrorMessage(error)

        // Quarantine in registry so it won't be activated in step 10
        this.quarantine(manifest.pluginId, error, result.quarantined)

        // In production, main-app boot failure is boot-fatal per spec §1.2
        if (isProduction()) {
          console.error(`[PluginBootService] FATAL: main-app boot failed: ${errorMessage}`)
          throw new Error(`main-app boot failed: ${errorMessage}`)
        }
      }
    }

    return registeredManifests
  }

  /**
   * Register every plugin that is not the main-app.
   */
  private registerOthers(manifests: PluginManifest[], result: PluginBootResult): PluginManifest[] {
    const registeredManifests: PluginManifest[] = []

    for (const manifest of manifests) {
      // Safe mode: disable ALL non-core plugins per spec section 7.1
      if (isSafeMode()) {
        console.log(`[PluginBootService] SAFE MODE: Skipping plugin "${manifest.pluginId}"`)
        result.disabled.push(manifest.pluginId)
        continue
      }

      try {
        const regResult = pluginRegistry.register(manifest)
        if (!regResult.success) {
          result.quarantined.push({
            pluginId: manifest.pluginId,
            error: regResult.errors.join('; '),
          })
          continue
        }
        registeredManifests.push(manifest)
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error)
        result.quarantined.push({ pluginId: manifest.pluginId, error: errorMessage })
      }
    }

    return registeredManifests
  }

  /**
   * Refuse to start in production when a declared plugin table is missing or not scoped as
   * declared: its rows would be visible to every tenant. Elsewhere it is only logged.
   *
   * @throws Error in production if any declared table fails the check
   */
  private async checkPluginTables(
    manifests: PluginManifest[],
    result: PluginBootResult
  ): Promise<void> {
    const problems = await findUnscopedPluginTables(manifests)
    if (problems.length === 0) {
      return
    }

    const message =
      `Plugin tables are not scoped as declared:\n  - ${problems.join('\n  - ')}\n` +
      'Run the plugin migrations, and make each migration call app.apply_tenant_rls() ' +
      'and app.assert_tenant_scoped_table() on the tenant tables it creates, or ' +
      'app.apply_platform_rls() and app.assert_platform_table() on its platform tables.'
    if (isProduction()) {
      console.error(`[PluginBootService] FATAL: ${message}`)
      throw new Error(message)
    }
    console.error(`[PluginBootService] ERROR: ${message}`)
    result.warnings.push(message)
  }

  /**
   * Quarantine the Tier C plugins whose enterprise features are unavailable.
   */
  private async checkEnterpriseRequirements(
    manifests: PluginManifest[],
    result: PluginBootResult
  ): Promise<void> {
    for (const manifest of manifests) {
      if (manifest.tier !== 'C' || manifest.requiresEnterprise !== true) {
        continue
      }

      let enterpriseAvailable = false
      try {
        const extension = await importOptional(
          // @ts-ignore - Optional module: not installed by default
          () => import('./plugin_boot_enterprise.js'),
          'services/plugins/plugin_boot_enterprise'
        )
        if (extension) {
          enterpriseAvailable = await extension.checkEnterpriseAvailability(
            manifest.requiredEnterpriseFeatures ?? []
          )
        }
      } catch (error) {
        console.warn(
          `[PluginBootService] Enterprise feature check failed for "${manifest.pluginId}":`,
          error
        )
      }
      if (!enterpriseAvailable) {
        const reason = `Tier C plugin "${manifest.pluginId}" requires enterprise features that are unavailable on this deployment`
        this.quarantine(manifest.pluginId, reason, result.quarantined)
      }
    }
  }

  /**
   * Run a boot step for each plugin still healthy, quarantining those that fail it.
   */
  private async forEachHealthy(
    manifests: PluginManifest[],
    result: PluginBootResult,
    step: (manifest: PluginManifest) => Promise<void>
  ): Promise<void> {
    for (const manifest of manifests) {
      if (pluginRegistry.get(manifest.pluginId)?.status === 'quarantined') {
        continue
      }

      try {
        await step(manifest)
      } catch (error) {
        this.quarantine(manifest.pluginId, error, result.quarantined)
      }
    }
  }

  /**
   * Quarantine a plugin and undo everything it registered so far.
   * Routes need no undo: they only reach the router once registration succeeded.
   */
  private quarantine(pluginId: string, error: unknown, quarantined: QuarantinedPlugin[]): void {
    const errorMessage = toErrorMessage(error)
    console.error(`[PluginBootService] Quarantining plugin "${pluginId}": ${errorMessage}`)

    pluginRegistry.quarantine(pluginId, errorMessage)
    hookRegistry.removeAllPluginHooks(pluginId)
    namespaceRegistry.unregisterPlugin(pluginId)
    resourceProviderRegistry.unregisterPlugin(pluginId)
    pluginAbilityRegistry.clear(pluginId)
    pluginJobRegistry.unregister(pluginId)
    purchaseHandlerRegistry.unregister(pluginId)
    refundHandlerRegistry.unregister(pluginId)

    if (!quarantined.some((entry) => entry.pluginId === pluginId)) {
      quarantined.push({ pluginId, error: errorMessage })
    }
  }

  /**
   * Validate the navigation pipeline, quarantining the plugins that break it.
   *
   * @throws Error if navigation is invalid without any plugin hook
   */
  private async validateNavigation(
    manifests: PluginManifest[],
    result: PluginBootResult
  ): Promise<void> {
    const contexts = await getNavValidationContexts(result.warnings)
    try {
      await validateFullNavPipeline(contexts)
      return
    } catch (error) {
      console.error(
        `[PluginBootService] Navigation is invalid, looking for the plugin at fault: ${toErrorMessage(error)}`
      )
    }

    // Collisions are only visible on the merged result, so take every plugin hook out
    // and add them back in boot order: the plugin that breaks a valid state is at fault.
    const candidates = manifests.filter(
      ({ pluginId }) => pluginRegistry.get(pluginId)?.status !== 'quarantined'
    )
    for (const { pluginId } of candidates) {
      hookRegistry.removeAllPluginHooks(pluginId)
    }
    await validateFullNavPipeline(contexts)

    for (const manifest of candidates) {
      try {
        await registerHooks(manifest, [])
        if (
          manifest.hooks?.some(({ hook }) => getRequiredHookCapability(hook) === 'ui:filter:nav')
        ) {
          await validateFullNavPipeline(contexts)
        }
      } catch (error) {
        this.quarantine(manifest.pluginId, error, result.quarantined)
      }
    }
  }

  /**
   * Grant capabilities to a plugin.
   */
  private async grantCapabilities(manifest: PluginManifest): Promise<void> {
    const { granted, denied } = capabilityEnforcer.decideGrants(manifest)

    if (denied.length > 0) {
      console.warn(`[PluginBootService] Denied capabilities for ${manifest.pluginId}:`, denied)
    }

    const deploymentGrantedCoreCapabilities = granted.filter((capability) =>
      isTierCRuntimeCoreCapability(capability)
    )

    pluginRegistry.grantCapabilities(manifest.pluginId, granted)
    pluginRegistry.setDeploymentGrantedCoreCapabilities(
      manifest.pluginId,
      deploymentGrantedCoreCapabilities
    )
  }

  /**
   * Emit audit events for boot results.
   */
  private async emitBootEvents(result: PluginBootResult): Promise<void> {
    // Emit boot event for active plugins
    for (const pluginId of result.active) {
      try {
        await auditEventEmitter.emit({
          tenantId: null, // System event
          type: AUDIT_EVENT_TYPES.PLUGIN_BOOT,
          actor: { type: 'system', id: null },
          resource: { type: 'plugin', id: pluginId },
          meta: { status: 'active' },
        })
      } catch {
        // Ignore audit failures during boot
      }
    }

    this.emitQuarantineEvents(result.quarantined)
  }

  private emitQuarantineEvents(quarantined: QuarantinedPlugin[]): void {
    for (const { pluginId, error } of quarantined) {
      try {
        auditEventEmitter.emit({
          tenantId: null, // System event
          type: AUDIT_EVENT_TYPES.PLUGIN_QUARANTINE,
          actor: { type: 'system', id: null },
          resource: { type: 'plugin', id: pluginId },
          meta: { reason: error },
        })
      } catch {
        // Ignore audit failures during boot
      }
    }
  }

  /**
   * Get boot status summary.
   */
  getStatus(): {
    booted: boolean
    stats: ReturnType<typeof pluginRegistry.getStats>
  } {
    return {
      booted: pluginRegistry.getActive().length > 0 || pluginRegistry.getQuarantined().length > 0,
      stats: pluginRegistry.getStats(),
    }
  }

  /**
   * Mount routes for all active plugins that can have routes.
   * This is called from a preload file AFTER kernel.ts is loaded,
   * so that named middleware like 'pluginEnforcement' are available.
   *
   * A plugin whose registration fails is quarantined; the others are still mounted.
   */
  async mountRoutes(): Promise<{ mounted: number; warnings: string[] }> {
    const warnings: string[] = []
    const quarantined: QuarantinedPlugin[] = []
    let mounted = 0

    logger.info('[PluginBootService] Mounting plugin routes...')

    for (const manifest of pluginRouteMounter.getRouteManifests()) {
      try {
        const mountResult = await pluginRouteMounter.mountPlugin(manifest)
        if (mountResult.success) {
          mounted++
        } else if (mountResult.error) {
          warnings.push(`Route mount warning for ${manifest.pluginId}: ${mountResult.error}`)
          if (!mountResult.skipped) {
            this.quarantine(manifest.pluginId, mountResult.error, quarantined)
          }
        }
      } catch (error) {
        warnings.push(`Route mount error for ${manifest.pluginId}: ${toErrorMessage(error)}`)
        this.quarantine(manifest.pluginId, error, quarantined)
      }
    }
    this.emitQuarantineEvents(quarantined)

    if (this.appBootPayload) {
      const ids = new Set(quarantined.map(({ pluginId }) => pluginId))
      const { active } = this.appBootPayload
      this.appBootPayload.active = active.filter((pluginId) => !ids.has(pluginId))
      this.appBootPayload.quarantined.push(...quarantined)
    }

    logger.info(`[PluginBootService] Mounted routes for ${mounted} plugins`)

    return { mounted, warnings }
  }

  /**
   * Fire 'app:boot' with the plugins active and quarantined at the end of startup.
   * Call it once routes are mounted: plugins add their listeners in register(), which
   * mountRoutes() calls. Does nothing if the boot did not complete.
   */
  async emitAppBoot(): Promise<void> {
    if (this.appBootPayload) {
      await hookRegistry.doAction('app:boot', this.appBootPayload)
    }
  }
}

/**
 * Global boot service instance.
 */
export const pluginBootService = new PluginBootService()
