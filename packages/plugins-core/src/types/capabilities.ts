/**
 * Plugin Capability Definitions
 *
 * Capabilities are permissions that plugins request access to.
 * All capabilities must be declared in plugin.meta.json and are
 * enforced at boot time and runtime with fail-closed behavior.
 */

import type { PluginTier } from './manifest.js'

/**
 * All available plugin capabilities.
 *
 * Tier A (UI plugins):
 * - ui:filter:* - Register filters/hooks for UI components
 *
 * Tier B (App plugins):
 * - app:routes - Register API routes under /api/v1/apps/{pluginId}
 * - app:db:read - Read from plugin-prefixed tables
 * - app:db:write - Write to plugin-prefixed tables
 * - app:jobs - Register background jobs
 * - app:http - Send outbound HTTP requests through the host's checked client
 * - app:authz - Register authorization resolver for plugin namespace
 * - app:billing:read - Read the current tenant's subscription tier
 * - app:billing:purchase - Sell declared one-off purchasables and fulfil completed purchases
 *
 * Tier C (Platform plugins):
 * - core:service:users:read - Read user data through core facade
 * - core:service:resources:read - Resolve resources through core facade
 * - core:service:permissions:manage - Register/check/grant/revoke plugin abilities
 * - core:service:notifications:send - Send notifications through core facade
 * - core:hooks:define - Dispatch plugin-defined hooks through core facade
 * - core:entity:fk:users - Allow FK references to users table in plugin migrations
 * - core:db:platform - Database client for the plugin's platform tables (`platformDb`)
 * - core:auth-tokens:issue - Issue and revoke tokens of `issuer: "oauth"` kinds (`authTokens.issue`)
 * - core:service:mail:send - Send email through the core mail service (`mail.send`)
 * - core:service:mail:contacts - Contact list of the core mail provider (`mailContacts`)
 *
 * Main-app tier (Design ownership, plus every Tier A, Tier B and Tier C capability):
 * - ui:design:global - Own global theme tokens and shell components
 * - ui:nav:baseline - Provide baseline navigation model
 */
export const PLUGIN_CAPABILITIES = {
  // Tier A - UI capabilities
  'ui:filter:nav': 'ui:filter:nav',
  'ui:filter:dashboard': 'ui:filter:dashboard',
  'ui:slot:header': 'ui:slot:header',
  'ui:slot:sidebar': 'ui:slot:sidebar',
  'ui:slot:footer': 'ui:slot:footer',

  // Tier B - App capabilities
  'app:routes': 'app:routes',
  'app:db:read': 'app:db:read',
  'app:db:write': 'app:db:write',
  'app:jobs': 'app:jobs',
  'app:http': 'app:http',
  'app:authz': 'app:authz',
  'app:billing:read': 'app:billing:read',
  'app:billing:purchase': 'app:billing:purchase',

  // Tier C - Platform capabilities
  'core:service:users:read': 'core:service:users:read',
  'core:service:resources:read': 'core:service:resources:read',
  'core:service:permissions:manage': 'core:service:permissions:manage',
  'core:service:notifications:send': 'core:service:notifications:send',
  'core:hooks:define': 'core:hooks:define',
  'core:entity:fk:users': 'core:entity:fk:users',
  'core:db:platform': 'core:db:platform',
  'core:auth-tokens:issue': 'core:auth-tokens:issue',
  'core:service:mail:send': 'core:service:mail:send',
  'core:service:mail:contacts': 'core:service:mail:contacts',

  // Main-app tier - Design capabilities
  'ui:design:global': 'ui:design:global',
  'ui:nav:baseline': 'ui:nav:baseline',
} as const

export type PluginCapability = (typeof PLUGIN_CAPABILITIES)[keyof typeof PLUGIN_CAPABILITIES]

/**
 * Capability requirement declared in plugin.meta.json.
 */
export interface CapabilityRequirement {
  /** The capability being requested */
  capability: PluginCapability
  /** Human-readable reason for why this capability is needed */
  reason: string
}

/**
 * Tier A capabilities (UI only, no server access).
 */
export const TIER_A_CAPABILITIES: PluginCapability[] = [
  PLUGIN_CAPABILITIES['ui:filter:nav'],
  PLUGIN_CAPABILITIES['ui:filter:dashboard'],
  PLUGIN_CAPABILITIES['ui:slot:header'],
  PLUGIN_CAPABILITIES['ui:slot:sidebar'],
  PLUGIN_CAPABILITIES['ui:slot:footer'],
]

/**
 * Tier B capabilities (requires server access).
 */
export const TIER_B_CAPABILITIES: PluginCapability[] = [
  PLUGIN_CAPABILITIES['app:routes'],
  PLUGIN_CAPABILITIES['app:db:read'],
  PLUGIN_CAPABILITIES['app:db:write'],
  PLUGIN_CAPABILITIES['app:jobs'],
  PLUGIN_CAPABILITIES['app:http'],
  PLUGIN_CAPABILITIES['app:authz'],
  PLUGIN_CAPABILITIES['app:billing:read'],
  PLUGIN_CAPABILITIES['app:billing:purchase'],
]

/**
 * Tier C capabilities (platform/core integrations).
 */
export const TIER_C_CAPABILITIES: PluginCapability[] = [
  PLUGIN_CAPABILITIES['core:service:users:read'],
  PLUGIN_CAPABILITIES['core:service:resources:read'],
  PLUGIN_CAPABILITIES['core:service:permissions:manage'],
  PLUGIN_CAPABILITIES['core:service:notifications:send'],
  PLUGIN_CAPABILITIES['core:hooks:define'],
  PLUGIN_CAPABILITIES['core:entity:fk:users'],
  PLUGIN_CAPABILITIES['core:db:platform'],
  PLUGIN_CAPABILITIES['core:auth-tokens:issue'],
  PLUGIN_CAPABILITIES['core:service:mail:send'],
  PLUGIN_CAPABILITIES['core:service:mail:contacts'],
]

/**
 * Main-app tier capabilities (design ownership).
 */
export const MAIN_APP_CAPABILITIES: PluginCapability[] = [
  PLUGIN_CAPABILITIES['ui:design:global'],
  PLUGIN_CAPABILITIES['ui:nav:baseline'],
]

/**
 * Whether plugins of this tier have the Tier C platform features: the core:* capabilities and
 * what goes with them (platform tables, defined hooks, wellKnown documents, admin routes).
 * The main-app has every Tier C feature, under the same checks as a Tier C plugin.
 */
export function hasTierCFeatures(tier: PluginTier): boolean {
  return tier === 'C' || tier === 'main-app'
}

/**
 * Validate that capabilities are appropriate for the plugin tier.
 *
 * @param tier - Plugin tier
 * @param capabilities - List of capabilities to validate
 * @param pluginId - Plugin ID (optional, used for validating plugin-specific capabilities)
 */
export function validateCapabilitiesForTier(
  tier: 'A' | 'B' | 'C' | 'main-app',
  capabilities: PluginCapability[],
  pluginId?: string
): { valid: boolean; invalidCapabilities: PluginCapability[] } {
  let allowedCapabilities: PluginCapability[]

  switch (tier) {
    case 'A':
      allowedCapabilities = TIER_A_CAPABILITIES
      break
    case 'B':
      allowedCapabilities = [...TIER_A_CAPABILITIES, ...TIER_B_CAPABILITIES]
      break
    case 'C':
      allowedCapabilities = [...TIER_A_CAPABILITIES, ...TIER_B_CAPABILITIES, ...TIER_C_CAPABILITIES]
      break
    case 'main-app':
      // Main-app can use every Tier A, Tier B and Tier C capability, and the design capabilities
      allowedCapabilities = [
        ...TIER_A_CAPABILITIES,
        ...TIER_B_CAPABILITIES,
        ...TIER_C_CAPABILITIES,
        ...MAIN_APP_CAPABILITIES,
      ]
      break
  }

  const invalidCapabilities = capabilities.filter((cap) => {
    // Check if it's in the allowed list
    if (allowedCapabilities.includes(cap)) {
      return false
    }

    // For Tier B, C and main-app, allow plugin-specific capabilities
    // These are custom capabilities that start with the plugin's namespace (e.g., "myapp.core")
    if ((tier === 'B' || tier === 'C' || tier === 'main-app') && pluginId) {
      const pluginPrefix = `${pluginId}.`
      if (cap.startsWith(pluginPrefix)) {
        return false // Valid plugin-specific capability
      }
    }

    return true // Invalid capability
  })

  return {
    valid: invalidCapabilities.length === 0,
    invalidCapabilities,
  }
}

/**
 * Capability a plugin must request to register a hook.
 * Returns null for hooks that are not tied to a capability.
 */
export function getRequiredHookCapability(hookName: string): PluginCapability | null {
  if (
    hookName === 'nav:items' ||
    hookName === 'nav:user-menu' ||
    hookName === 'ui:user:menu' ||
    hookName.startsWith('ui:nav:')
  ) {
    return PLUGIN_CAPABILITIES['ui:filter:nav']
  }
  if (hookName.startsWith('dashboard:')) {
    return PLUGIN_CAPABILITIES['ui:filter:dashboard']
  }
  // Its listeners receive a database client
  if (hookName === 'notification:deliver') {
    return PLUGIN_CAPABILITIES['app:db:read']
  }
  return null
}

/**
 * Check if a capability string is valid.
 */
export function isValidCapability(capability: string): capability is PluginCapability {
  return Object.values(PLUGIN_CAPABILITIES).includes(capability as PluginCapability)
}
