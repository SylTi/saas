/**
 * Plugin Manifest Types
 *
 * The plugin.meta.json contract that all plugins must follow.
 */

import type { CapabilityRequirement } from './capabilities.js'
import { getRequiredHookCapability, hasTierCFeatures } from './capabilities.js'
import type { HookRegistration } from './hooks.js'
import type { TranslationRef } from './i18n.js'

/**
 * User role for plugin access control.
 * Matches UserRole from @saas/shared.
 */
export type PluginRequiredRole = 'admin' | 'user' | 'guest'

/**
 * Valid required role values for validation.
 */
export const VALID_REQUIRED_ROLES: readonly PluginRequiredRole[] = ['admin', 'user', 'guest'] as const

/**
 * Access control configuration for plugin UI routes.
 * Enforced by the plugin layout at /apps/[pluginId].
 */
export interface PluginAccessControl {
  /**
   * Minimum role required to access the plugin UI.
   * - 'admin': Only admins can access
   * - 'user': Admins and regular users (not guests)
   * - 'guest': Anyone authenticated (default if not specified)
   */
  requiredRole?: PluginRequiredRole
}

/**
 * Auth token scope declaration for plugin integrations.
 */
export interface PluginAuthTokenScope {
  /** Unique scope identifier (e.g., "mcp:read") */
  id: string
  /** Human-readable label, shown when `labelKey` is absent or does not resolve */
  label: string
  /** Translation of the label. Resolve it with translateDeclaredText() */
  labelKey?: TranslationRef
  /** Optional description for UI, shown when `descriptionKey` is absent or does not resolve */
  description?: string
  /** Translation of the description. Resolve it with translateDeclaredText() */
  descriptionKey?: TranslationRef
  /** Whether this scope is checked by default */
  defaultChecked?: boolean
  /** Always granted: required at issuance and cannot be unticked in the UI */
  required?: boolean
}

/**
 * An API route that tokens of a kind may call.
 */
export interface PluginAuthTokenRoute {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** Route pattern exactly as the API declares it, e.g. "/api/v1/notifications/:id" */
  pattern: string
  /** Scope of the kind the token must hold. `null`: any token of the kind */
  scope: string | null
  /** Route parameter that must equal the token's tenant */
  tenantParam?: string
}

/**
 * Auth token kind declaration for plugin integrations.
 */
export interface PluginAuthTokenKind {
  /** Unique kind identifier (e.g., "integration", "browser_ext") */
  id: string
  /** Human-readable title */
  title: string
  /** Optional description for UI */
  description?: string
  /** Optional create dialog title */
  createTitle?: string
  /** Optional create dialog description */
  createDescription?: string
  /** Optional empty state message */
  emptyMessage?: string
  /** Optional revoke confirmation message */
  revokeMessage?: string
  /**
   * App path of the page where this kind's tokens are managed (e.g. "/dashboard/assistants").
   * Profile → Integrations links to that page instead of listing the kind.
   */
  page?: string
  /** Allowed scopes for this token kind */
  scopes: PluginAuthTokenScope[]
  /**
   * API routes the tokens may call with `Authorization: Bearer <token>`.
   * Without it, the tokens cannot authenticate API requests.
   */
  routes?: PluginAuthTokenRoute[]
  /** Also accept `Authorization: Basic base64(<any username>:<token>)`. Requires `routes` */
  basicAuth?: boolean
  /**
   * `"oauth"`: the tokens are only issued by an OAuth sign-in that a Tier C or main-app plugin runs
   * (`authTokens.issue`), never through `/api/v1/auth-tokens`. Requires `routes`, which may
   * then include routes of that plugin, such as its MCP endpoint.
   */
  issuer?: 'oauth'
}

/**
 * Auth token configuration for plugin integrations.
 */
export interface PluginAuthTokensConfig {
  kinds: PluginAuthTokenKind[]
}

/**
 * Plugin tiers define access levels:
 * - A: UI plugins (unprivileged) - filters/slots only, no server routes, no DB
 * - B: App plugins (moderately privileged) - routes, own tables, background jobs
 * - C: Platform plugins (privileged) - controlled core service facades + Tier B features
 * - main-app: Design ownership (exactly one allowed) - global theme, baseline nav, shells
 */
export type PluginTier = 'A' | 'B' | 'C' | 'main-app'

/**
 * Plugin migration configuration.
 * Only required for Tier B plugins with database tables.
 */
export interface PluginMigrationConfig {
  /** Directory containing migration files (relative to package root) */
  dir: string
  /** Current schema version (monotonic increasing integer) */
  schemaVersion: number
}

/**
 * Plugin table declaration.
 *
 * A table belongs to a tenant by default: it has tenant_id and tenant RLS. A Tier C or
 * main-app plugin may declare a table with `scope: "platform"` instead: it belongs to the whole app, and only
 * the plugin's platform database client (`platformDb`, "core:db:platform") reaches its rows.
 * Both are checked at boot time.
 */
export type PluginTableDeclaration =
  | {
      /** Table name (must be prefixed with plugin_{pluginId}_) */
      name: string
      scope?: 'tenant'
      /** Must always be true for a tenant table */
      hasTenantId: true
    }
  | {
      /** Table name (must be prefixed with plugin_{pluginId}_) */
      name: string
      /** Tier C and main-app only. Created with app.apply_platform_rls(table, pluginId) */
      scope: 'platform'
      hasTenantId?: never
    }

export interface PluginFeatureDefinition {
  /** Default tenant state when no per-tenant override exists */
  defaultEnabled: boolean
}

export type PluginFeaturesMap = Record<string, PluginFeatureDefinition>

/**
 * One-off item a plugin sells (e.g. a credit pack).
 *
 * The manifest only declares the SKU. Admins map each SKU to a provider price
 * (`/api/v1/admin/purchasable-prices`); the host owns checkout and the webhook,
 * then hands the completed purchase to the plugin's fulfilment handler.
 */
export interface PluginPurchasableDefinition {
  /** Stable identifier, unique within the plugin (e.g. "credits-500") */
  sku: string
  /** Human-readable name shown to admins and buyers */
  displayName: string
  /** Optional longer description */
  description?: string
}

/**
 * The plugin.meta.json structure.
 * This is the source of truth for plugin metadata.
 */
export interface PluginManifest {
  /** Unique plugin identifier (e.g., 'motion', 'notes'): lowercase letters/numbers with single - or _ separators */
  pluginId: string

  /** Package name (e.g., '@plugins/motion-boards') */
  packageName: string

  /** Semantic version (e.g., '1.0.0') */
  version: string

  /** Plugin tier (A or B) */
  tier: PluginTier

  /** Human-readable display name */
  displayName?: string

  /** Brief description of the plugin */
  description?: string

  /** Capabilities requested by this plugin */
  requestedCapabilities: CapabilityRequirement[]

  /** Hook registrations (optional) */
  hooks?: HookRegistration[]

  /** Tier C and main-app: action hooks this plugin is allowed to dispatch */
  definedHooks?: string[]

  /** Tier C and main-app: filter hooks this plugin is allowed to dispatch */
  definedFilters?: string[]

  /**
   * Tier C and main-app: documents served at the site root, `/.well-known/{name}` and below, such as
   * `oauth-protected-resource`. Registered with `routes.wellKnown(name, handler)`.
   */
  wellKnown?: string[]

  /** Optional route/runtime feature gates managed by core policy */
  features?: PluginFeaturesMap

  /** One-off purchasables sold by this plugin (requires "app:billing:purchase") */
  purchasables?: PluginPurchasableDefinition[]

  /**
   * Route prefix for Tier B plugins.
   *
   * Security: Plugins are ALWAYS mounted at /api/v1/apps/{pluginId}.
   * Custom prefixes are only allowed as subpaths of this base path.
   *
   * Valid examples:
   * - undefined (uses default: /api/v1/apps/{pluginId})
   * - "/api/v1/apps/notes" (exact match)
   * - "/api/v1/apps/notes/v2" (subpath)
   *
   * Invalid examples (will be ignored with a warning):
   * - "/api/v1/other" (outside plugin namespace)
   * - "/apps/notes" (missing /api/v1 prefix)
   *
   * The plugin route mounter enforces this constraint to prevent
   * plugins from shadowing core routes or other plugins' routes.
   */
  routePrefix?: string

  /** Tables declared by this plugin (Tier B only) */
  tables?: PluginTableDeclaration[]

  /**
   * Global tables that are NOT tenant-scoped (requires explicit approval).
   * main-app only: ignored for every other tier (see isGlobalPluginTable).
   */
  globalTables?: string[]

  /** Migration configuration (Tier B only, if plugin has DB) */
  migrations?: PluginMigrationConfig

  /** Authorization namespace (Tier B and main-app only): always "{pluginId}.", e.g. 'notes.' */
  authzNamespace?: string

  /** Tier C: deployment requires enterprise core support */
  requiresEnterprise?: boolean

  /** Tier C: enterprise features required by this plugin */
  requiredEnterpriseFeatures?: string[]

  /** Minimum required app version (semver). Informational: not enforced at boot. */
  minAppVersion?: string

  /** Plugin dependencies (other plugin IDs). Informational: not enforced at boot. */
  dependencies?: string[]

  /**
   * Access control for plugin UI routes.
   * If not specified, any authenticated user can access.
   */
  accessControl?: PluginAccessControl

  /**
   * Auth token configuration for integrations.
   * When provided, the core /api/v1/auth-tokens endpoint enforces
   * allowed token kinds and scopes based on this configuration.
   */
  authTokens?: PluginAuthTokensConfig
}

// The id ends up in route patterns, table prefixes and authorization namespaces.
const PLUGIN_ID_PATTERN = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/
const HOOK_NAMESPACE_PATTERN = /^[a-z0-9-]+:[a-z0-9]+(?:[._-][a-z0-9]+)*$/i
const FEATURE_ID_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/i
export const PURCHASABLE_SKU_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/
export const PURCHASABLE_SKU_MAX_LENGTH = 64

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

/**
 * Requested capability ids, ignoring malformed entries (reported separately).
 */
function getRequestedCapabilityIds(manifest: PluginManifest): string[] {
  if (!Array.isArray(manifest.requestedCapabilities)) return []

  return manifest.requestedCapabilities
    .filter((entry) => isRecord(entry) && isNonEmptyString(entry.capability))
    .map((entry) => entry.capability)
}

function validateRequestedCapabilities(
  manifest: PluginManifest,
  capabilityIds: string[],
  errors: string[]
): void {
  if (!Array.isArray(manifest.requestedCapabilities)) {
    errors.push('requestedCapabilities must be an array')
  } else if (capabilityIds.length !== manifest.requestedCapabilities.length) {
    errors.push('requestedCapabilities entries must be objects with a "capability" string')
  }
}

function validateAuthzNamespace(manifest: PluginManifest, errors: string[]): void {
  if (manifest.authzNamespace === undefined) return

  const expectedNamespace = `${manifest.pluginId}.`
  if (manifest.authzNamespace !== expectedNamespace) {
    errors.push(
      `authzNamespace must be "${expectedNamespace}" (got "${String(manifest.authzNamespace)}"). ` +
        'Plugins cannot authorize abilities outside their namespace.'
    )
  }
}

/**
 * Validate hook declarations. A missing handler or capability is only a warning,
 * because plugins released before these checks existed must keep booting.
 */
function validateHooks(
  manifest: PluginManifest,
  capabilityIds: string[],
  errors: string[],
  warnings: string[]
): void {
  if (manifest.hooks === undefined) return

  if (!Array.isArray(manifest.hooks)) {
    errors.push('hooks must be an array')
    return
  }

  for (const entry of manifest.hooks) {
    if (!isRecord(entry) || !isNonEmptyString(entry.hook)) {
      errors.push('hooks entries must be objects with a "hook" string')
      continue
    }

    if (entry.handler === undefined) {
      warnings.push(`hooks["${entry.hook}"] has no handler and will not run`)
    } else if (!isNonEmptyString(entry.handler)) {
      errors.push(`hooks["${entry.hook}"].handler must be a non-empty string`)
    }

    if (entry.priority !== undefined && !Number.isFinite(entry.priority)) {
      errors.push(`hooks["${entry.hook}"].priority must be a finite number if provided`)
    }

    if (entry.tenantless !== undefined && typeof entry.tenantless !== 'boolean') {
      errors.push(`hooks["${entry.hook}"].tenantless must be a boolean if provided`)
    }

    const requiredCapability = getRequiredHookCapability(entry.hook)
    if (requiredCapability && !capabilityIds.includes(requiredCapability)) {
      warnings.push(
        `hooks["${entry.hook}"] should request the "${requiredCapability}" capability in requestedCapabilities`
      )
    }
  }
}

function validateRoutePrefix(pluginId: string, routePrefix: string, errors: string[]): void {
  const expectedPrefix = `/api/v1/apps/${pluginId}`
  const isExactMatch = routePrefix === expectedPrefix
  const isSubPath = routePrefix.startsWith(expectedPrefix + '/')
  if (!isExactMatch && !isSubPath) {
    errors.push(
      `routePrefix must be exactly "${expectedPrefix}" or start with "${expectedPrefix}/" ` +
        `(got "${routePrefix}"). Plugins cannot mount routes outside their namespace.`
    )
  }
}

/**
 * Whether a declared table is exempt from tenant scoping. Only the main-app may declare
 * global tables: globalTables is ignored for every other tier.
 */
export function isGlobalPluginTable(manifest: PluginManifest, tableName: string): boolean {
  return (
    manifest.tier === 'main-app' &&
    Array.isArray(manifest.globalTables) &&
    manifest.globalTables.includes(tableName)
  )
}

function validatePluginTables(manifest: PluginManifest, errors: string[]): void {
  const { pluginId, tier, tables } = manifest
  if (!tables) return
  if (!Array.isArray(tables)) {
    errors.push('tables must be an array')
    return
  }

  for (const table of tables) {
    if (!isRecord(table) || !isNonEmptyString(table.name)) {
      errors.push('tables entries must be objects with a "name" string')
      continue
    }
    // Read as the manifest file may have them, whatever the declared type allows
    const { name, scope, hasTenantId } = table as { name: string; scope?: unknown; hasTenantId?: unknown }
    if (!name.startsWith(`plugin_${pluginId}_`)) {
      errors.push(`Table "${name}" must be prefixed with "plugin_${pluginId}_"`)
    }
    if (scope === 'platform') {
      if (!hasTierCFeatures(tier)) {
        errors.push(`Table "${name}": only Tier C and main-app plugins can declare scope "platform"`)
      }
      if (hasTenantId !== undefined) {
        errors.push(`Table "${name}" has scope "platform" and cannot declare hasTenantId`)
      }
      // A global table skips the boot RLS check, which a platform table must pass
      if (Array.isArray(manifest.globalTables) && manifest.globalTables.includes(name)) {
        errors.push(`Table "${name}" has scope "platform" and cannot be listed in globalTables`)
      }
    } else if (scope !== undefined && scope !== 'tenant') {
      errors.push(`Table "${name}": scope must be "tenant" or "platform"`)
    } else if (hasTenantId !== true && !isGlobalPluginTable(manifest, name)) {
      errors.push(`Table "${name}" must declare hasTenantId: true`)
    }
  }
}

/** Whether the manifest declares a table that belongs to the whole app. */
function hasPlatformTables(manifest: PluginManifest): boolean {
  return (
    Array.isArray(manifest.tables) &&
    manifest.tables.some((table) => isRecord(table) && table.scope === 'platform')
  )
}

function validateMigrations(migrations: PluginMigrationConfig | undefined, errors: string[]): void {
  if (!migrations) return

  if (!Number.isInteger(migrations.schemaVersion) || migrations.schemaVersion < 0) {
    errors.push('migrations.schemaVersion must be a non-negative integer')
  }
  if (!migrations.dir || typeof migrations.dir !== 'string') {
    errors.push('migrations.dir is required when migrations is specified')
  } else if (/^(?:[\\/]|[a-z]:)/i.test(migrations.dir) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(migrations.dir)) {
    errors.push('migrations.dir must be a relative path inside the plugin package')
  }
}

function validateDefinedHookNames(
  pluginId: string,
  hookNames: string[] | undefined,
  fieldName: 'definedHooks' | 'definedFilters',
  errors: string[]
): void {
  if (!hookNames) return
  if (!Array.isArray(hookNames)) {
    errors.push(`${fieldName} must be an array`)
    return
  }

  for (const hookName of hookNames) {
    if (typeof hookName !== 'string' || hookName.length === 0) {
      errors.push(`${fieldName} must contain only non-empty strings`)
      continue
    }

    if (!hookName.startsWith(`${pluginId}:`)) {
      errors.push(`${fieldName} hook "${hookName}" must be prefixed with "${pluginId}:"`)
    }

    if (!HOOK_NAMESPACE_PATTERN.test(hookName)) {
      errors.push(
        `${fieldName} hook "${hookName}" is invalid. Expected format "{pluginId}:{event.name}"`
      )
    }
  }
}

function validateFeatures(features: PluginFeaturesMap | undefined, errors: string[]): void {
  if (features === undefined) {
    return
  }

  if (typeof features !== 'object' || features === null || Array.isArray(features)) {
    errors.push('features must be an object mapping feature IDs to { defaultEnabled: boolean }')
    return
  }

  for (const [featureId, definition] of Object.entries(features)) {
    if (!FEATURE_ID_PATTERN.test(featureId)) {
      errors.push(
        `Feature "${featureId}" is invalid. Expected format "{name}" using letters/numbers with optional . _ - separators.`
      )
      continue
    }

    if (typeof definition !== 'object' || definition === null || Array.isArray(definition)) {
      errors.push(`features["${featureId}"] must be an object`)
      continue
    }

    if (typeof definition.defaultEnabled !== 'boolean') {
      errors.push(`features["${featureId}"].defaultEnabled must be a boolean`)
    }
  }
}

function validatePurchasableEntry(
  entry: PluginPurchasableDefinition,
  seenSkus: Set<string>,
  errors: string[]
): void {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    errors.push('purchasables entries must be objects')
    return
  }

  const { sku, displayName, description } = entry
  if (
    typeof sku !== 'string' ||
    sku.length > PURCHASABLE_SKU_MAX_LENGTH ||
    !PURCHASABLE_SKU_PATTERN.test(sku)
  ) {
    errors.push(
      `purchasables sku "${String(sku)}" is invalid. Expected lowercase letters/numbers with optional . _ - separators (max ${PURCHASABLE_SKU_MAX_LENGTH} chars).`
    )
  } else if (seenSkus.has(sku)) {
    errors.push(`purchasables contains duplicate sku "${sku}"`)
  } else {
    seenSkus.add(sku)
  }

  if (typeof displayName !== 'string' || displayName.trim().length === 0) {
    errors.push(`purchasables["${String(sku)}"].displayName is required and must be a string`)
  }

  if (description !== undefined && typeof description !== 'string') {
    errors.push(`purchasables["${String(sku)}"].description must be a string if provided`)
  }
}

function validatePurchasables(
  manifest: PluginManifest,
  capabilityIds: string[],
  errors: string[]
): void {
  const { purchasables } = manifest
  if (purchasables === undefined) {
    return
  }

  if (manifest.tier === 'A') {
    errors.push('Tier A plugins cannot declare purchasables (no server runtime)')
    return
  }

  if (!Array.isArray(purchasables)) {
    errors.push('purchasables must be an array')
    return
  }

  const seenSkus = new Set<string>()
  for (const entry of purchasables) {
    validatePurchasableEntry(entry, seenSkus, errors)
  }

  if (purchasables.length > 0 && !capabilityIds.includes('app:billing:purchase')) {
    errors.push(
      'purchasables require the "app:billing:purchase" capability in requestedCapabilities.'
    )
  }
}

function isTranslationRef(value: unknown): value is TranslationRef {
  if (!value || typeof value !== 'object') return false
  const { namespace, key } = value as Record<string, unknown>
  return (
    typeof namespace === 'string' && namespace !== '' && typeof key === 'string' && key !== ''
  )
}

const AUTH_TOKEN_ROUTE_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])

function validateAuthTokenRoutes(
  pluginId: string,
  kind: PluginAuthTokenKind,
  scopeIds: Set<string>,
  errors: string[]
): void {
  const label = `authTokens.kinds["${kind.id}"]`
  if (kind.basicAuth !== undefined && typeof kind.basicAuth !== 'boolean') {
    errors.push(`${label}.basicAuth must be a boolean if provided`)
  }
  if (kind.issuer !== undefined && kind.issuer !== 'oauth') {
    errors.push(`${label}.issuer must be "oauth" if provided`)
  }
  if (kind.routes === undefined) {
    if (kind.basicAuth) {
      errors.push(`${label}.basicAuth requires routes`)
    }
    if (kind.issuer === 'oauth') {
      errors.push(`${label}.issuer "oauth" requires routes`)
    }
    return
  }
  if (!Array.isArray(kind.routes) || kind.routes.length === 0) {
    errors.push(`${label}.routes must be a non-empty array if provided`)
    return
  }

  for (const route of kind.routes) {
    if (!route || typeof route !== 'object') {
      errors.push(`${label}.routes entries must be objects`)
      continue
    }
    if (!AUTH_TOKEN_ROUTE_METHODS.has(route.method)) {
      errors.push(`${label}.routes[].method must be one of GET, POST, PUT, PATCH, DELETE`)
    }
    if (typeof route.pattern !== 'string' || !route.pattern.startsWith('/')) {
      errors.push(`${label}.routes[].pattern must be a string starting with "/"`)
      continue
    }
    // The Tier C or main-app plugin that issues an OAuth kind may serve some of its routes (authTokens.issue)
    if (
      kind.issuer !== 'oauth' &&
      route.pattern.startsWith('/api/v1/apps/') &&
      !route.pattern.startsWith(`/api/v1/apps/${pluginId}/`)
    ) {
      errors.push(`${label}.routes pattern "${route.pattern}" belongs to another plugin`)
    }
    if (route.pattern === '/api/v1/admin' || route.pattern.startsWith('/api/v1/admin/')) {
      errors.push(`${label}.routes pattern "${route.pattern}" is an admin route`)
    }
    if (route.scope !== null && !scopeIds.has(route.scope)) {
      errors.push(
        `${label}.routes pattern "${route.pattern}" names undeclared scope "${route.scope}"`
      )
    }
    if (
      route.tenantParam !== undefined &&
      (typeof route.tenantParam !== 'string' ||
        !route.pattern.split('/').includes(`:${route.tenantParam}`))
    ) {
      errors.push(
        `${label}.routes pattern "${route.pattern}" has no parameter ":${route.tenantParam}"`
      )
    }
  }
}

function validateAuthTokens(
  pluginId: string,
  authTokens: PluginAuthTokensConfig | undefined,
  errors: string[]
): void {
  if (authTokens === undefined) return

  if (!authTokens || !Array.isArray(authTokens.kinds) || authTokens.kinds.length === 0) {
    errors.push('authTokens.kinds must be a non-empty array')
  } else {
    const kindIds = new Set<string>()

    for (const kind of authTokens.kinds) {
      if (!kind || typeof kind !== 'object') {
        errors.push('authTokens.kinds entries must be objects')
        continue
      }

      if (!kind.id || typeof kind.id !== 'string') {
        errors.push('authTokens.kinds[].id is required and must be a string')
      } else if (kindIds.has(kind.id)) {
        errors.push(`authTokens.kinds contains duplicate id "${kind.id}"`)
      } else {
        kindIds.add(kind.id)
      }

      if (!kind.title || typeof kind.title !== 'string') {
        errors.push('authTokens.kinds[].title is required and must be a string')
      }

      const optionalFields: Array<[keyof PluginAuthTokenKind, string]> = [
        ['description', 'description'],
        ['createTitle', 'createTitle'],
        ['createDescription', 'createDescription'],
        ['emptyMessage', 'emptyMessage'],
        ['revokeMessage', 'revokeMessage'],
      ]
      for (const [fieldKey, fieldName] of optionalFields) {
        const value = kind[fieldKey]
        if (value !== undefined && typeof value !== 'string') {
          errors.push(`authTokens.kinds[].${fieldName} must be a string if provided`)
        }
      }

      if (
        kind.page !== undefined &&
        (typeof kind.page !== 'string' || !kind.page.startsWith('/') || kind.page.startsWith('//'))
      ) {
        errors.push('authTokens.kinds[].page must be an app path starting with "/" if provided')
      }

      if (!Array.isArray(kind.scopes) || kind.scopes.length === 0) {
        errors.push(`authTokens.kinds["${kind.id ?? 'unknown'}"].scopes must be a non-empty array`)
        continue
      }

      const scopeIds = new Set<string>()
      for (const scope of kind.scopes) {
        if (!scope || typeof scope !== 'object') {
          errors.push(`authTokens.kinds["${kind.id ?? 'unknown'}"].scopes entries must be objects`)
          continue
        }

        if (!scope.id || typeof scope.id !== 'string') {
          errors.push('authTokens.kinds[].scopes[].id is required and must be a string')
        } else if (scopeIds.has(scope.id)) {
          errors.push(
            `authTokens.kinds["${kind.id ?? 'unknown'}"].scopes contains duplicate id "${scope.id}"`
          )
        } else {
          scopeIds.add(scope.id)
        }

        if (!scope.label || typeof scope.label !== 'string') {
          errors.push('authTokens.kinds[].scopes[].label is required and must be a string')
        }

        if (scope.description !== undefined && typeof scope.description !== 'string') {
          errors.push('authTokens.kinds[].scopes[].description must be a string if provided')
        }

        for (const field of ['labelKey', 'descriptionKey'] as const) {
          if (scope[field] !== undefined && !isTranslationRef(scope[field])) {
            errors.push(
              `authTokens.kinds[].scopes[].${field} must be { namespace, key } with non-empty strings if provided`
            )
          }
        }

        if (scope.defaultChecked !== undefined && typeof scope.defaultChecked !== 'boolean') {
          errors.push('authTokens.kinds[].scopes[].defaultChecked must be a boolean if provided')
        }

        if (scope.required !== undefined && typeof scope.required !== 'boolean') {
          errors.push('authTokens.kinds[].scopes[].required must be a boolean if provided')
        }
      }

      validateAuthTokenRoutes(pluginId, kind, scopeIds, errors)
    }
  }
}

function validateAccessControl(
  accessControl: PluginAccessControl | undefined,
  errors: string[]
): void {
  if (accessControl === undefined) return

  if (
    typeof accessControl !== 'object' ||
    accessControl === null ||
    Array.isArray(accessControl)
  ) {
    errors.push('accessControl must be a plain object (not null or array)')
  } else if (accessControl.requiredRole !== undefined) {
    if (!VALID_REQUIRED_ROLES.includes(accessControl.requiredRole as PluginRequiredRole)) {
      errors.push(
        `accessControl.requiredRole must be one of: ${VALID_REQUIRED_ROLES.join(', ')} ` +
          `(got "${accessControl.requiredRole}")`
      )
    }
  }
}

const WELL_KNOWN_NAME_PATTERN = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/

function validateWellKnown(wellKnown: string[] | undefined, errors: string[]): void {
  if (wellKnown === undefined) return
  if (!Array.isArray(wellKnown)) {
    errors.push('wellKnown must be an array of document names')
    return
  }
  const seen = new Set<string>()
  for (const name of wellKnown) {
    if (typeof name !== 'string' || !WELL_KNOWN_NAME_PATTERN.test(name)) {
      errors.push(
        `wellKnown name ${JSON.stringify(name)} is invalid. Expected lowercase letters/numbers with . or - separators`
      )
    } else if (seen.has(name)) {
      errors.push(`wellKnown contains duplicate name "${name}"`)
    }
    seen.add(String(name))
  }
}

function rejectTierCFields(label: string, manifest: PluginManifest, errors: string[]): void {
  if (manifest.wellKnown !== undefined) {
    errors.push(`${label} plugins cannot declare wellKnown (Tier C and main-app only)`)
  }
  if (manifest.definedHooks && manifest.definedHooks.length > 0) {
    errors.push(`${label} plugins cannot declare definedHooks (Tier C and main-app only)`)
  }
  if (manifest.definedFilters && manifest.definedFilters.length > 0) {
    errors.push(`${label} plugins cannot declare definedFilters (Tier C and main-app only)`)
  }
  rejectEnterpriseFields(label, manifest, errors)
}

/** Only a Tier C plugin may depend on enterprise features: the main-app cannot be quarantined. */
function rejectEnterpriseFields(label: string, manifest: PluginManifest, errors: string[]): void {
  if (manifest.requiresEnterprise !== undefined) {
    errors.push(`${label} plugins cannot declare requiresEnterprise`)
  }
  if (manifest.requiredEnterpriseFeatures !== undefined) {
    errors.push(`${label} plugins cannot declare requiredEnterpriseFeatures`)
  }
}

/** Routes, tables and migrations of a Tier B or Tier C plugin. */
function validateServerFeatures(manifest: PluginManifest, errors: string[]): void {
  if (manifest.routePrefix) {
    validateRoutePrefix(manifest.pluginId, manifest.routePrefix, errors)
  }

  validatePluginTables(manifest, errors)
  validateMigrations(manifest.migrations, errors)
}

function validateTierB(
  manifest: PluginManifest,
  capabilityIds: string[],
  errors: string[]
): void {
  validateServerFeatures(manifest, errors)

  validateAuthzNamespace(manifest, errors)

  // Authz namespace requires app:authz capability
  if (
    manifest.authzNamespace &&
    Array.isArray(manifest.requestedCapabilities) &&
    !capabilityIds.includes('app:authz')
  ) {
    errors.push(
      'authzNamespace requires the "app:authz" capability. ' +
        'Add { capability: "app:authz", reason: "..." } to requestedCapabilities.'
    )
  }

  rejectTierCFields('Tier B', manifest, errors)
}

/** Platform tables, defined hooks and wellKnown documents of a Tier C or main-app plugin. */
function validateTierCFeatures(
  manifest: PluginManifest,
  capabilityIds: string[],
  errors: string[]
): void {
  if (
    hasPlatformTables(manifest) &&
    Array.isArray(manifest.requestedCapabilities) &&
    !capabilityIds.includes('core:db:platform')
  ) {
    errors.push('Platform tables require the "core:db:platform" capability in requestedCapabilities.')
  }

  validateDefinedHookNames(manifest.pluginId, manifest.definedHooks, 'definedHooks', errors)
  validateDefinedHookNames(manifest.pluginId, manifest.definedFilters, 'definedFilters', errors)
  validateWellKnown(manifest.wellKnown, errors)

  const hasDefinedHooks = (manifest.definedHooks?.length ?? 0) > 0
  const hasDefinedFilters = (manifest.definedFilters?.length ?? 0) > 0
  if (
    (hasDefinedHooks || hasDefinedFilters) &&
    Array.isArray(manifest.requestedCapabilities) &&
    !capabilityIds.includes('core:hooks:define')
  ) {
    errors.push(
      'definedHooks/definedFilters require the "core:hooks:define" capability in requestedCapabilities.'
    )
  }
}

function validateTierC(
  manifest: PluginManifest,
  capabilityIds: string[],
  errors: string[]
): void {
  validateServerFeatures(manifest, errors)

  if (manifest.authzNamespace !== undefined) {
    errors.push('Tier C plugins cannot set authzNamespace (it is derived as "{pluginId}.")')
  }

  validateTierCFeatures(manifest, capabilityIds, errors)

  if (
    manifest.requiresEnterprise !== undefined &&
    typeof manifest.requiresEnterprise !== 'boolean'
  ) {
    errors.push('requiresEnterprise must be a boolean if provided')
  }

  if (manifest.requiredEnterpriseFeatures !== undefined) {
    if (
      !Array.isArray(manifest.requiredEnterpriseFeatures) ||
      manifest.requiredEnterpriseFeatures.some(
        (featureId) => typeof featureId !== 'string' || featureId.trim().length === 0
      )
    ) {
      errors.push('requiredEnterpriseFeatures must be an array of non-empty strings')
    }
  }

  if (
    manifest.requiresEnterprise !== true &&
    (manifest.requiredEnterpriseFeatures?.length ?? 0) > 0
  ) {
    errors.push('requiredEnterpriseFeatures can only be declared when requiresEnterprise is true')
  }
}

/** Tier A plugins are UI only: they cannot have Tier B features. */
function validateTierA(manifest: PluginManifest, errors: string[]): void {
  if (manifest.routePrefix) {
    errors.push('Tier A plugins cannot have routePrefix (they have no server routes)')
  }
  if (manifest.tables && manifest.tables.length > 0) {
    errors.push('Tier A plugins cannot have database tables')
  }
  if (manifest.migrations) {
    errors.push('Tier A plugins cannot have migrations')
  }
  if (manifest.authzNamespace) {
    errors.push('Tier A plugins cannot have authzNamespace')
  }
  rejectTierCFields('Tier A', manifest, errors)
  if (manifest.features !== undefined) {
    errors.push('Tier A plugins cannot declare features (no server/runtime feature gates)')
  }
}

/**
 * Main-app tier: design ownership + optional Tier B and Tier C features.
 */
function validateMainApp(
  manifest: PluginManifest,
  capabilityIds: string[],
  errors: string[]
): void {
  // Main-app cannot have routePrefix (routes go through standard plugin mount)
  if (manifest.routePrefix) {
    errors.push('main-app tier cannot have routePrefix (routes are mounted at app level)')
  }

  // Main-app CAN have tables, migrations, and authzNamespace (like Tier B)
  if (manifest.globalTables !== undefined && !Array.isArray(manifest.globalTables)) {
    errors.push('globalTables must be an array of table names')
  }
  validatePluginTables(manifest, errors)
  validateMigrations(manifest.migrations, errors)

  validateAuthzNamespace(manifest, errors)

  // Main-app must request design capabilities
  if (
    Array.isArray(manifest.requestedCapabilities) &&
    !capabilityIds.includes('ui:design:global')
  ) {
    errors.push(
      'main-app tier must request "ui:design:global" capability. ' +
        'Add { capability: "ui:design:global", reason: "..." } to requestedCapabilities.'
    )
  }

  validateTierCFeatures(manifest, capabilityIds, errors)
  rejectEnterpriseFields('main-app', manifest, errors)
}

/**
 * Validate a plugin manifest.
 * Never throws: malformed input is reported in `errors`.
 */
export function validatePluginManifest(manifest: PluginManifest): {
  valid: boolean
  errors: string[]
  warnings: string[]
} {
  const errors: string[] = []
  const warnings: string[] = []

  if (!isRecord(manifest)) {
    return { valid: false, errors: ['manifest must be an object'], warnings }
  }

  const requestedCapabilityIds = getRequestedCapabilityIds(manifest)

  // Required fields
  if (!manifest.pluginId || typeof manifest.pluginId !== 'string') {
    errors.push('pluginId is required and must be a string')
  } else if (!PLUGIN_ID_PATTERN.test(manifest.pluginId)) {
    errors.push(
      `pluginId "${manifest.pluginId}" is invalid. Expected lowercase letters/numbers with single - or _ separators.`
    )
  }

  if (!manifest.packageName || typeof manifest.packageName !== 'string') {
    errors.push('packageName is required and must be a string')
  }

  if (!manifest.version || typeof manifest.version !== 'string') {
    errors.push('version is required and must be a string')
  }

  if (!manifest.tier || !['A', 'B', 'C', 'main-app'].includes(manifest.tier)) {
    errors.push('tier must be "A", "B", "C", or "main-app"')
  }

  validateRequestedCapabilities(manifest, requestedCapabilityIds, errors)
  validateHooks(manifest, requestedCapabilityIds, errors, warnings)

  validateAuthTokens(manifest.pluginId, manifest.authTokens, errors)

  for (const capabilityId of requestedCapabilityIds) {
    if (capabilityId.startsWith('core:') && capabilityId.includes('.')) {
      errors.push(
        `Capability "${capabilityId}" is invalid. core:* capabilities must use ":" separators, not "."`
      )
    }
  }

  if (!hasTierCFeatures(manifest.tier)) {
    const coreCapabilities = requestedCapabilityIds.filter((capabilityId) =>
      capabilityId.startsWith('core:')
    )
    if (coreCapabilities.length > 0) {
      errors.push(
        `Only Tier C and main-app plugins can request core:* capabilities. Found: ${coreCapabilities.join(', ')}`
      )
    }
  }

  validateFeatures(manifest.features, errors)
  validatePurchasables(manifest, requestedCapabilityIds, errors)

  if (manifest.tier === 'A') {
    validateTierA(manifest, errors)
  } else if (manifest.tier === 'B') {
    validateTierB(manifest, requestedCapabilityIds, errors)
  } else if (manifest.tier === 'C') {
    validateTierC(manifest, requestedCapabilityIds, errors)
  } else if (manifest.tier === 'main-app') {
    validateMainApp(manifest, requestedCapabilityIds, errors)
  }

  validateAccessControl(manifest.accessControl, errors)

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  }
}

/**
 * Plugin state in the registry.
 */
export type PluginStatus = 'pending' | 'booting' | 'active' | 'quarantined' | 'disabled'

/**
 * Plugin runtime state after boot.
 */
export interface PluginRuntimeState {
  /** Plugin manifest */
  manifest: PluginManifest
  /** Current status */
  status: PluginStatus
  /** Error message if quarantined */
  errorMessage?: string
  /** Capabilities that were granted */
  grantedCapabilities: string[]
  /** Tier C or main-app runtime core capabilities granted at deployment scope */
  deploymentGrantedCoreCapabilities?: string[]
  /** Boot timestamp */
  bootedAt?: Date
}
