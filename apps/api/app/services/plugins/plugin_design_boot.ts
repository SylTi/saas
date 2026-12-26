/**
 * Plugin Design Boot
 *
 * Boot-time checks of the main-app design and of the navigation built from it.
 */

import type { AppDesign, PluginManifest } from '@saas/plugins-core'
import {
  pluginRegistry,
  designRegistry,
  isAppDesign,
  validateThemeTokens,
  resolveDesignDefaultLocale,
  setDefaultLocale,
  assertNoIdCollisions,
  buildNavModel,
} from '@saas/plugins-core'
import { serverPluginLoaders } from '@saas/config/plugins/server'
import {
  buildBoundedNavValidationContexts,
  type NavValidationContextDescriptor,
} from './nav_validation_contexts.js'
import { buildValidationEntitlementSets } from './nav_validation_entitlements.js'
import SubscriptionTier from '#models/subscription_tier'

const MAX_NAV_VALIDATION_CONTEXTS = (() => {
  const parsed = Number.parseInt(process.env.PLUGIN_NAV_VALIDATION_MAX_CONTEXTS ?? '', 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 5000
})()

/**
 * Register main-app design.
 * Called immediately after main-app plugin registration.
 *
 * Validates per spec:
 * - §2.1: AppShell is required
 * - §2.1: cssVars is required in appTokens()
 * - §5.3: Collision detection on baseline nav
 */
export async function registerMainAppDesign(manifest: PluginManifest): Promise<void> {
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

  // Validate and apply the design's default locale (boot-fatal when unsupported)
  try {
    setDefaultLocale(resolveDesignDefaultLocale(design))
  } catch (error) {
    throw new Error(`Main-app plugin "${manifest.pluginId}" ${(error as Error).message}`)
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
export async function validateFullNavPipeline(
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
export async function getNavValidationContexts(
  warnings: string[]
): Promise<NavValidationContextDescriptor[]> {
  const { contexts, fullSize } = buildBoundedNavValidationContexts({
    tierLevels: await getValidationTierLevels(),
    entitlementSets: getValidationEntitlementSets(),
    maxContexts: MAX_NAV_VALIDATION_CONTEXTS,
  })

  if (contexts.length < fullSize) {
    const message =
      `Navigation validation covers ${contexts.length} of ${fullSize} contexts. ` +
      `Increase PLUGIN_NAV_VALIDATION_MAX_CONTEXTS to validate all of them.`
    console.warn(`[PluginBootService] ${message}`)
    warnings.push(message)
  }

  return contexts
}

/**
 * Get tier levels used for nav validation contexts.
 * Includes active DB tiers and default guardrails.
 */
async function getValidationTierLevels(): Promise<number[]> {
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
function getValidationEntitlementSets(): ReadonlySet<string>[] {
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
