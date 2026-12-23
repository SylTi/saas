/**
 * Plugin Boot Service
 *
 * Boot-time reconciliation of plugins.
 * Handles plugin discovery, validation, capability granting, and quarantine.
 *
 * CRITICAL: Plugin failures are isolated - one plugin failing does not crash the app.
 * An error that escapes boot() stops the API, so only failures of the plugin system
 * itself may escape (schema behind, main-app missing or broken in production).
 */

import type { ActionCallback, PluginManifest, AppDesign } from '@saas/plugins-core'
import {
  pluginRegistry,
  capabilityEnforcer,
  hookRegistry,
  designRegistry,
  isAppDesign,
  validateThemeTokens,
  assertNoIdCollisions,
  buildNavModel,
  getRequiredHookCapability,
  FILTER_HOOKS,
  ACTION_HOOKS,
} from '@saas/plugins-core'
import { serverPluginLoaders, loadAllPluginManifests } from '@saas/config/plugins/server'
import { pluginSchemaChecker } from './plugin_schema_checker.js'
import { pluginRouteMounter } from './plugin_route_mounter.js'
import { pluginAbilityRegistry } from './plugin_ability_registry.js'
import { assertHookAllowed, detachActionHandler } from './plugin_hook_capabilities.js'
import {
  buildBoundedNavValidationContexts,
  type NavValidationContextDescriptor,
} from './nav_validation_contexts.js'
import { buildValidationEntitlementSets } from './nav_validation_entitlements.js'
import { resourceProviderRegistry } from './resource_provider_registry.js'
import { namespaceRegistry } from '#services/authz/namespace_registry'
import {
  purchaseHandlerRegistry,
  refundHandlerRegistry,
} from '#services/plugin_purchases/purchase_handler_registry'
import { auditEventEmitter } from '#services/audit_event_emitter'
import { AUDIT_EVENT_TYPES } from '@saas/shared'
import type { AuthzResolver } from '@saas/shared'
import SubscriptionTier from '#models/subscription_tier'

/**
 * Check if running in safe mode.
 * Safe mode disables all UI overrides (admin/auth) and all non-core plugins.
 * Per spec section 7.1: keeps auth and admin reachable.
 */
function isSafeMode(): boolean {
  return process.env.SAFE_MODE === '1' || process.env.SAFE_MODE === 'true'
}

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

const RESOURCES_HOOK = ACTION_HOOKS['app:resources.register']

type ResourceFailure = { pluginId: string; error: unknown }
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
  private static readonly MAX_NAV_VALIDATION_CONTEXTS = (() => {
    const parsed = Number.parseInt(process.env.PLUGIN_NAV_VALIDATION_MAX_CONTEXTS ?? '', 10)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 5000
  })()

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
    const registeredManifests: PluginManifest[] = []

    // Register main-app first
    for (const manifest of mainAppManifests) {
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
        await this.registerMainAppDesign(manifest)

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

    // Then register other plugins (unless in safe mode)
    for (const manifest of otherManifests) {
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

    // 3. Check schema compatibility (FATAL on mismatch, skipped in test mode)
    const isTestEnv = process.env.NODE_ENV === 'test'
    if (isTestEnv) {
      console.log('[PluginBootService] Skipping schema compatibility check in test mode')
    } else {
      console.log('[PluginBootService] Checking schema compatibility...')
      const pluginsWithMigrations = registeredManifests.filter(
        (m) => (m.tier === 'B' || m.tier === 'C' || m.tier === 'main-app') && m.migrations
      )
      await pluginSchemaChecker.checkCompatibility(pluginsWithMigrations)
    }

    // 4. Tier C enterprise dependency check
    console.log('[PluginBootService] Checking Tier C enterprise dependencies...')
    for (const manifest of registeredManifests) {
      if (manifest.tier !== 'C' || manifest.requiresEnterprise !== true) {
        continue
      }

      let enterpriseAvailable = false
      try {
        // @ts-ignore - Enterprise feature: module may not exist on public repo
        const { checkEnterpriseAvailability } = await import('./plugin_boot_enterprise.js')
        enterpriseAvailable = await checkEnterpriseAvailability(
          manifest.requiredEnterpriseFeatures ?? []
        )
      } catch (error) {
        // Enterprise module not available or check failed
        if (error instanceof Error && error.message.includes('Cannot find module')) {
          // Module doesn't exist on public repo — skip silently
        } else {
          console.warn(
            `[PluginBootService] Enterprise feature check failed for "${manifest.pluginId}":`,
            error
          )
        }
      }
      if (!enterpriseAvailable) {
        const reason = `Tier C plugin "${manifest.pluginId}" requires enterprise features that are unavailable on this deployment`
        this.quarantine(manifest.pluginId, reason, result.quarantined)
      }
    }

    // 5. Grant capabilities
    console.log('[PluginBootService] Granting capabilities...')
    for (const manifest of registeredManifests) {
      const plugin = pluginRegistry.get(manifest.pluginId)
      if (plugin?.status === 'quarantined') {
        continue
      }

      try {
        await this.grantCapabilities(manifest)
      } catch (error) {
        this.quarantine(manifest.pluginId, error, result.quarantined)
      }
    }

    // 6. Register hooks
    console.log('[PluginBootService] Registering hooks...')
    const resourceFailures: ResourceFailure[] = []
    for (const manifest of registeredManifests) {
      const plugin = pluginRegistry.get(manifest.pluginId)
      if (plugin?.status !== 'quarantined') {
        try {
          await this.registerHooks(manifest, resourceFailures)
        } catch (error) {
          this.quarantine(manifest.pluginId, error, result.quarantined)
        }
      }
    }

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
    for (const manifest of registeredManifests) {
      const plugin = pluginRegistry.get(manifest.pluginId)
      if (
        plugin?.status !== 'quarantined' &&
        (manifest.tier === 'B' || manifest.tier === 'C' || manifest.tier === 'main-app')
      ) {
        try {
          await this.registerAuthzResolver(manifest)
        } catch (error) {
          this.quarantine(manifest.pluginId, error, result.quarantined)
        }
      }
    }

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

    return result
  }

  /**
   * Register main-app design.
   * Called immediately after main-app plugin registration.
   *
   * Validates per spec:
   * - §2.1: AppShell is required
   * - §2.1: cssVars is required in appTokens()
   * - §5.3: Collision detection on baseline nav
   */
  private async registerMainAppDesign(manifest: PluginManifest): Promise<void> {
    if (manifest.tier !== 'main-app') {
      return
    }

    console.log(`[PluginBootService] Loading design from main-app plugin "${manifest.pluginId}"...`)

    const loader = serverPluginLoaders[manifest.pluginId]
    if (!loader) {
      throw new Error(`No loader found for main-app plugin "${manifest.pluginId}"`)
    }

    const pluginModule = await loader()

    // Look for design export
    const design = (pluginModule as Record<string, unknown>).design as AppDesign | undefined
    if (!design) {
      throw new Error(
        `Main-app plugin "${manifest.pluginId}" must export a "design" object implementing AppDesign interface`
      )
    }

    // Validate design contract (spec §2.1)
    if (!isAppDesign(design)) {
      throw new Error(
        `Main-app plugin "${manifest.pluginId}" design is invalid. ` +
          `Required: designId, displayName, appTokens(), navBaseline(), AppShell`
      )
    }

    // Validate cssVars in appTokens (spec §2.1)
    const tokens = design.appTokens()
    const tokenValidation = validateThemeTokens(tokens)
    if (!tokenValidation.valid) {
      throw new Error(
        `Main-app plugin "${manifest.pluginId}" appTokens() invalid: ${tokenValidation.errors.join('; ')}`
      )
    }

    // Validate baseline nav for collisions (spec §5.3 - boot-fatal)
    // Check multiple contexts to catch role-specific collisions
    const validationContexts = [
      {
        name: 'admin',
        context: {
          userRole: 'admin' as const,
          entitlements: new Set<string>(['admin']),
          tenantId: 'validation',
          tierLevel: 99,
          hasMultipleTenants: true,
        },
      },
      {
        name: 'user',
        context: {
          userRole: 'user' as const,
          entitlements: new Set<string>(),
          tenantId: 'validation',
          tierLevel: 1,
          hasMultipleTenants: false,
        },
      },
      {
        name: 'guest',
        context: {
          userRole: 'guest' as const,
          entitlements: new Set<string>(),
          tenantId: null,
          tierLevel: 0,
          hasMultipleTenants: false,
        },
      },
    ]

    for (const { name, context } of validationContexts) {
      try {
        const baselineNav = design.navBaseline(context)
        assertNoIdCollisions(baselineNav)
      } catch (collisionError) {
        throw new Error(
          `Main-app plugin "${manifest.pluginId}" baseline nav has ID collisions for ${name} context: ` +
            (collisionError instanceof Error ? collisionError.message : String(collisionError))
        )
      }
    }
    console.log('[PluginBootService] Baseline nav collision check passed for all contexts')

    // Register the design
    designRegistry.register(design)
    console.log(`[PluginBootService] Registered design "${design.designId}" from main-app plugin`)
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
    const contexts = await this.getNavValidationContexts(result)
    try {
      await this.validateFullNavPipeline(contexts)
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
    await this.validateFullNavPipeline(contexts)

    for (const manifest of candidates) {
      try {
        await this.registerHooks(manifest, [])
        if (
          manifest.hooks?.some(({ hook }) => getRequiredHookCapability(hook) === 'ui:filter:nav')
        ) {
          await this.validateFullNavPipeline(contexts)
        }
      } catch (error) {
        this.quarantine(manifest.pluginId, error, result.quarantined)
      }
    }
  }

  /**
   * Validate full navigation pipeline with hooks.
   *
   * This runs buildNavModel with skipHooks: false to catch collisions
   * that only appear after hooks modify the navigation.
   *
   * Validates against a context matrix:
   * - admin + multi-tenant
   * - admin + single-tenant
   * - user + multi-tenant
   * - user + single-tenant
   * - guest
   *
   * @throws Error if any collision is detected
   */
  private async validateFullNavPipeline(
    validationContexts: NavValidationContextDescriptor[]
  ): Promise<void> {
    const design = designRegistry.get()
    const collisionErrors: string[] = []

    for (const { name, context } of validationContexts) {
      try {
        // Build with full pipeline including hooks
        // skipPermissionFilter: true - we want to check ALL items for collisions
        // quietMode: true - suppress "mandatory item restored" logs during validation
        await buildNavModel({
          design,
          context,
          skipHooks: false, // Run hooks - this is the key difference from baseline validation
          skipPermissionFilter: true, // Check all items, not just visible ones
          skipValidation: false, // Enable collision detection
          quietMode: true, // Suppress expected logs during validation (spec §5.3)
        })
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error)
        collisionErrors.push(`[${name}] ${errorMessage}`)
      }
    }

    if (collisionErrors.length > 0) {
      throw new Error(
        `Full pipeline collision detected in ${collisionErrors.length} context(s):\n` +
          collisionErrors.join('\n')
      )
    }
  }

  /**
   * Build the context matrix for nav validation.
   *
   * Its size depends on the active tiers and on the capabilities of all plugins
   * together, so a matrix over the limit is reduced: no single plugin is at fault.
   */
  private async getNavValidationContexts(
    result: PluginBootResult
  ): Promise<NavValidationContextDescriptor[]> {
    const { contexts, fullSize } = buildBoundedNavValidationContexts({
      tierLevels: await this.getValidationTierLevels(),
      entitlementSets: this.getValidationEntitlementSets(),
      maxContexts: PluginBootService.MAX_NAV_VALIDATION_CONTEXTS,
    })

    if (contexts.length < fullSize) {
      const message =
        `Navigation validation covers ${contexts.length} of ${fullSize} contexts. ` +
        `Increase PLUGIN_NAV_VALIDATION_MAX_CONTEXTS to validate all of them.`
      console.warn(`[PluginBootService] ${message}`)
      result.warnings.push(message)
    }

    return contexts
  }

  /**
   * Get tier levels used for nav validation contexts.
   * Includes active DB tiers and default guardrails.
   */
  private async getValidationTierLevels(): Promise<number[]> {
    const defaultLevels = [0, 1, 99]

    try {
      const activeTiers = await SubscriptionTier.query().where('is_active', true).select('level')
      const levels = new Set<number>(defaultLevels)

      for (const tier of activeTiers) {
        if (Number.isFinite(tier.level)) {
          levels.add(Math.trunc(tier.level))
        }
      }
      return Array.from(levels).sort((a, b) => a - b)
    } catch (error) {
      console.warn(
        '[PluginBootService] Failed to load subscription tiers for nav validation, using defaults:',
        error instanceof Error ? error.message : String(error)
      )
      return defaultLevels
    }
  }

  /**
   * Build entitlement sets used for nav validation contexts.
   * Includes baseline role entitlements plus known granted capabilities.
   */
  private getValidationEntitlementSets(): ReadonlySet<string>[] {
    const allGrantedCapabilities = new Set<string>()
    const grantedByPlugin: Array<ReadonlySet<string>> = []

    for (const plugin of pluginRegistry.getAll()) {
      const pluginGranted = new Set<string>()
      for (const capability of plugin.grantedCapabilities) {
        allGrantedCapabilities.add(capability)
        pluginGranted.add(capability)
      }
      if (pluginGranted.size > 0) {
        grantedByPlugin.push(pluginGranted)
      }
    }

    return buildValidationEntitlementSets({
      allGrantedCapabilities,
      grantedByPlugin,
    })
  }

  /**
   * Grant capabilities to a plugin.
   */
  private async grantCapabilities(manifest: PluginManifest): Promise<void> {
    const decision = capabilityEnforcer.decideGrants(manifest)
    const granted: string[] = []
    const denied: string[] = [...decision.denied]

    for (const capability of decision.granted) {
      if (manifest.tier !== 'C' || !isTierCRuntimeCoreCapability(capability)) {
        granted.push(capability)
        continue
      }

      if (capability === 'core:service:notifications:send' && !this.hasNotificationService()) {
        denied.push(capability)
        continue
      }

      granted.push(capability)
    }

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
   * Register hooks declared in manifest.
   */
  private async registerHooks(
    manifest: PluginManifest,
    resourceFailures: ResourceFailure[]
  ): Promise<void> {
    if (!manifest.hooks || manifest.hooks.length === 0) {
      return
    }

    // Load plugin module to get hook handlers
    const loader = serverPluginLoaders[manifest.pluginId]
    if (!loader) {
      return
    }

    const pluginModule = await loader()

    // Build sets of known hook names for O(1) lookup
    const knownFilterHooks = new Set<string>(Object.values(FILTER_HOOKS))
    const knownActionHooks = new Set<string>(Object.values(ACTION_HOOKS))

    for (const hookReg of manifest.hooks) {
      assertHookAllowed(manifest, hookReg.hook)

      // Get handler function from plugin module
      const handler = (pluginModule as Record<string, unknown>)[hookReg.handler]
      if (typeof handler !== 'function') {
        console.warn(
          `[PluginBootService] Hook handler "${hookReg.handler}" not found in plugin "${manifest.pluginId}"`
        )
        continue
      }

      // Determine if it's a filter or action based on known hook constants
      // Priority: known filter > known action > fallback to filter for UI hooks
      const isKnownFilter = knownFilterHooks.has(hookReg.hook)
      const isKnownAction = knownActionHooks.has(hookReg.hook)

      // Warn if hook is unknown (not in either constant)
      if (!isKnownFilter && !isKnownAction) {
        console.warn(
          `[PluginBootService] Unknown hook "${hookReg.hook}" from plugin "${manifest.pluginId}". ` +
            'Consider adding it to FILTER_HOOKS or ACTION_HOOKS constants.'
        )
      }

      // Classify: known action → action, everything else → filter (safer default for UI hooks)
      const isAction = isKnownAction && !isKnownFilter

      if (isAction) {
        hookRegistry.addAction(
          hookReg.hook,
          manifest.pluginId,
          hookReg.hook === RESOURCES_HOOK
            ? this.isolateResourceHandler(
                manifest.pluginId,
                handler as ActionCallback,
                resourceFailures
              )
            : detachActionHandler(manifest.pluginId, hookReg.hook, handler as ActionCallback),
          {
            priority: hookReg.priority,
          }
        )
      } else {
        hookRegistry.addFilter(
          hookReg.hook,
          manifest.pluginId,
          handler as (data: unknown) => unknown,
          {
            priority: hookReg.priority,
          }
        )
      }
    }
  }

  /**
   * Bind a resource registration handler to its plugin: it gets a registry that
   * remembers who registered what, and its failure is recorded against the plugin.
   */
  private isolateResourceHandler(
    pluginId: string,
    handler: ActionCallback,
    failures: ResourceFailure[]
  ): ActionCallback {
    return async (_data, context) => {
      try {
        await handler({ registry: resourceProviderRegistry.forPlugin(pluginId) }, context)
      } catch (error) {
        failures.push({ pluginId, error })
      }
    }
  }

  /**
   * Register authz resolver for a plugin namespace.
   */
  private async registerAuthzResolver(manifest: PluginManifest): Promise<void> {
    const authzNamespace = manifest.tier === 'C' ? `${manifest.pluginId}.` : manifest.authzNamespace
    if (!authzNamespace) {
      return
    }

    // Security: Plugin MUST have app:authz capability to register an authz resolver
    const plugin = pluginRegistry.get(manifest.pluginId)
    if (!plugin || !plugin.grantedCapabilities.includes('app:authz')) {
      console.warn(
        `[PluginBootService] Plugin "${manifest.pluginId}" declares authzNamespace but lacks app:authz capability. Skipping authz resolver registration.`
      )
      return
    }

    // Load plugin module to get resolver
    const loader = serverPluginLoaders[manifest.pluginId]
    if (!loader) {
      return
    }

    const pluginModule = await loader()

    // Look for authzResolver export
    const resolver = (pluginModule as Record<string, unknown>).authzResolver as
      AuthzResolver | undefined
    if (!resolver || typeof resolver !== 'function') {
      console.warn(
        `[PluginBootService] No authzResolver export found in plugin "${manifest.pluginId}"`
      )
      return
    }

    // Register the namespace
    namespaceRegistry.register(manifest.pluginId, authzNamespace, resolver)
    console.log(
      `[PluginBootService] Registered authz namespace "${authzNamespace}" for plugin "${manifest.pluginId}"`
    )
  }

  /**
   * Return whether the core notification service is available.
   *
   * Core notification service is available when the notifications module is present.
   */
  private hasNotificationService(): boolean {
    return true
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

    console.log('[PluginBootService] Mounting plugin routes...')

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

    console.log(`[PluginBootService] Mounted routes for ${mounted} plugins`)

    return { mounted, warnings }
  }
}

/**
 * Global boot service instance.
 */
export const pluginBootService = new PluginBootService()
