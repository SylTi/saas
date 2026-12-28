/**
 * Design Types
 *
 * Types for the design system that allows a main-app plugin
 * to own global theme and layout.
 */

import type { PluginTranslations } from './i18n.js'
import type { NavContext, NavModel } from './navigation.js'
import type { SupportedLocale } from '../i18n/locales.js'

/**
 * Theme tokens that can be customized.
 * These map to CSS custom properties.
 *
 * Per spec §2.1: cssVars is the canonical substrate (REQUIRED).
 * Typed properties (colorPrimary, borderRadius, etc.) are optional
 * conveniences that MUST map to cssVars when used.
 */
export interface ThemeTokens {
  /**
   * Raw CSS variables (REQUIRED canonical substrate per spec §2.1).
   * Keys should be CSS custom property names like '--brand', '--background'.
   */
  cssVars: Record<string, string>

  /** Application name (e.g., 'MyProduct') - used for page title */
  appName?: string
  /** Application description for metadata */
  appDescription?: string
  /** Logo URL for header/branding (e.g., '/logo.svg') */
  logoUrl?: string
  /** Favicon URL for browser tab (e.g., '/favicon.png') */
  faviconUrl?: string

  // ---- Typed convenience properties (optional extensions) ----
  // These MUST map to cssVars when used. They provide better DX/type safety.

  /** Primary brand color */
  colorPrimary?: string
  /** Primary color on hover */
  colorPrimaryHover?: string
  /** Secondary/accent color */
  colorSecondary?: string
  /** Background color */
  colorBackground?: string
  /** Surface/card background */
  colorSurface?: string
  /** Text color */
  colorText?: string
  /** Muted text color */
  colorTextMuted?: string
  /** Border color */
  colorBorder?: string
  /** Error/danger color */
  colorError?: string
  /** Success color */
  colorSuccess?: string
  /** Warning color */
  colorWarning?: string
  /** Info color */
  colorInfo?: string

  /** Border radius (e.g., '0.5rem') */
  borderRadius?: string
  /** Border radius small */
  borderRadiusSm?: string
  /** Border radius large */
  borderRadiusLg?: string

  /** Font family for body text */
  fontFamily?: string
  /** Font family for headings */
  fontFamilyHeading?: string
  /** Font family for monospace/code */
  fontFamilyMono?: string

  /** Base font size */
  fontSize?: string
  /** Small font size */
  fontSizeSm?: string
  /** Large font size */
  fontSizeLg?: string

  /** Spacing unit (e.g., '0.25rem') */
  spacingUnit?: string

  /** Shadow for elevated elements */
  shadow?: string
  /** Shadow medium */
  shadowMd?: string
  /** Shadow large */
  shadowLg?: string

  // Note: For additional custom tokens, use cssVars.
  // The index signature was removed because it conflicts with cssVars type.
}

/**
 * Shell area types.
 */
export type ShellArea = 'app' | 'admin' | 'auth' | 'landing'

/**
 * Props passed to shell components.
 */
export interface ShellProps {
  /** Navigation model */
  nav: NavModel

  /** Navigation context */
  navContext: NavContext

  /** Current area */
  area: ShellArea

  /** Child content to render */
  children: unknown // React.ReactNode on frontend

  /** Current pathname for active state */
  pathname?: string
}

/**
 * Shell component type (will be React component on frontend).
 */
export type ShellComponent = (props: ShellProps) => unknown

/**
 * Shell override configuration.
 */
export interface ShellOverride {
  /** The area this shell is for */
  area: ShellArea

  /** The shell component */
  Shell: ShellComponent

  /**
   * Whether this shell should wrap the default or replace it.
   * Default is 'replace'.
   */
  mode?: 'replace' | 'wrap'
}

/**
 * Partial theme tokens for area overrides.
 * Unlike ThemeTokens, cssVars is optional here since area overrides
 * only need to specify what they want to change.
 */
export interface PartialThemeTokens extends Omit<ThemeTokens, 'cssVars'> {
  /** Optional CSS variables to override */
  cssVars?: Record<string, string>
}

/**
 * Theme and shell override for an area.
 */
export interface AreaOverride {
  /** Optional theme tokens for this area (partial override) */
  tokens?: PartialThemeTokens

  /** Optional shell override for this area */
  shell?: {
    Shell: ShellComponent
  }
}

/**
 * Props passed to a custom header override.
 * All slots are provided by the skeleton and can be arranged freely.
 */
export interface HeaderOverrideProps {
  /** Brand slot (logo + app name link) */
  brand: unknown // React.ReactNode on frontend
  /** Main navigation slot (typically nav.main) */
  mainNavigation: unknown // React.ReactNode on frontend
  /** Tenant switcher slot */
  tenantSwitcher: unknown // React.ReactNode on frontend
  /** User menu slot */
  userMenu: unknown // React.ReactNode on frontend
  /** Pending-auth slot (cookie exists, user still loading) */
  pendingNavigation: unknown // React.ReactNode on frontend
  /** Guest auth actions slot (Sign in / Get started) */
  authActions: unknown // React.ReactNode on frontend
  /** Whether the user is authenticated */
  isAuthenticated: boolean
  /** Whether session cookie exists but user is still loading */
  isPendingUser: boolean
}

/**
 * Widget descriptor for the `ui:header:actions` filter hook.
 * Plugins register these to inject components into the header action area.
 */
export interface HeaderActionWidget {
  /** Unique widget ID (e.g., 'notifications-bell') */
  id: string
  /** React component to render */
  component: () => unknown // React.ReactElement on frontend
  /** Sort order (lower = further left). Default: 50 */
  order?: number
}

/**
 * Named slots available for declarative header layout.
 */
export type HeaderLayoutSlot =
  | 'brand'
  | 'mainNavigation'
  | 'tenantSwitcher'
  | 'userMenu'
  | 'pendingNavigation'
  | 'authActions'
  | 'themeToggle'

/**
 * Declarative header layout model.
 * Responsive behavior is handled by skeleton CSS.
 */
export interface HeaderLayoutModel {
  left: HeaderLayoutSlot[]
  center?: HeaderLayoutSlot[]
  right: HeaderLayoutSlot[]
}

/**
 * Header override configuration.
 * Allows main-app plugins to control header layout while reusing skeleton slots.
 */
export interface HeaderOverride {
  /** Full component override (maximum flexibility). */
  Header?: (props: HeaderOverrideProps) => unknown
  /** Declarative layout override (preferred when sufficient). */
  layout?: (ctx: { isAuthenticated: boolean; isPendingUser: boolean }) => HeaderLayoutModel
}

/**
 * Props for AppProviders wrapper component.
 */
export interface AppProvidersProps {
  children: unknown // React.ReactNode on frontend
}

/**
 * App Design interface.
 * Implemented by the main-app plugin to provide global design.
 */
export interface AppDesign {
  /** Unique design ID (matches plugin ID) */
  designId: string

  /** Display name for the design */
  displayName: string

  /**
   * Default language of the app (one of SUPPORTED_LOCALES, e.g. 'fr').
   * Used when a visitor has no locale cookie and no Accept-Language entry
   * matches a supported locale (including search crawlers). Default: 'en'.
   */
  defaultLocale?: SupportedLocale

  /**
   * Get theme tokens for the product area.
   * Must be pure (no I/O, no fetch).
   * These are applied as CSS custom properties.
   */
  appTokens(): ThemeTokens

  /**
   * Main app shell component (REQUIRED per spec §2.1).
   * Used for the product area (always used).
   * May be a Client Component.
   */
  AppShell: ShellComponent

  /**
   * Get baseline navigation model.
   * Must be pure (no I/O, no fetch, no async).
   * This is the starting point before hooks are applied.
   */
  navBaseline(context: NavContext): NavModel

  /**
   * Optional override for skeleton admin area.
   * If missing or crashing, skeleton uses its default admin theme/shell.
   */
  adminOverride?: AreaOverride

  /**
   * Optional override for skeleton auth pages (login/register).
   * Same fallback semantics.
   */
  authOverride?: AreaOverride

  /**
   * Optional override for skeleton header layout.
   * If missing or crashing, skeleton uses its default header.
   *
   * This controls placement/layout of header slots (brand, main nav,
   * tenant switcher, user menu), not their underlying security behavior.
   */
  headerOverride?: HeaderOverride

  /**
   * Paths of pages the main-app plugin serves at the site root without login,
   * such as `['/', '/pricing', '/legal']`.
   *
   * Each path is exact: lowercase letters, digits and dashes in `/`-separated
   * segments. A path whose first segment belongs to the host (login, dashboard,
   * admin, api, ...) is ignored with an error, as is any malformed path. The page
   * itself comes from `matchPublicPage(path)` in the plugin's client module.
   * Without `'/'`, the host keeps its own home page.
   */
  publicPages?: string[]

  /**
   * Where the host sends a signed-in user: after login, registration or OAuth
   * sign-in, and away from pages they cannot use (admin pages for non-admins).
   * Default: `'/dashboard'`.
   *
   * Must be a same-site path such as `'/app'`, outside the auth and admin pages;
   * any other value is ignored with an error. Links that name the dashboard page
   * itself (navigation entries) still point to `/dashboard`.
   */
  homePath?: string

  /**
   * Path of the page where a signed-in user lets an AI assistant use the app, for the OAuth
   * sign-in of the MCP plugin. Default: `'/oauth/authorize'`.
   *
   * Same rules as `publicPages`, but the page requires a session: a signed-out visitor
   * signs in first and comes back. An invalid value is ignored with an error.
   */
  oauthConnectPath?: string

  /**
   * Optional wording overrides for the skeleton's own pages (namespace `skeleton`).
   * Per locale, key → text. Merged key by key over the core catalogs; missing keys
   * keep the core text. Read from the server design and ignored in safe mode.
   */
  skeletonTranslations?: PluginTranslations

  /**
   * Optional wording overrides for the catalogs of plugins, by plugin ID (translation
   * namespace), then per locale, key → text. E.g. `{ mcp: { fr: { 'connect.failed': '…' } } }`.
   * Merged key by key over the plugin's catalogs; missing keys keep the plugin's text.
   * Read from the server design and ignored in safe mode. `skeleton` (see
   * `skeletonTranslations`) and the main app's own ID are reserved and ignored.
   */
  pluginTranslations?: Record<string, PluginTranslations>

  /**
   * Pages that draw the whole screen: the skeleton renders neither its header nor the area shell.
   * A pattern is an exact path (`/pricing`) or a subtree (`/app/*` matches `/app` and below).
   * Read on the server. Invalid patterns are ignored. Ignored in safe mode.
   */
  fullPagePaths?: string[]

  /**
   * Pages without the skeleton header; the area shell (AppShell, authOverride.shell, ...) still applies.
   * Same pattern format and rules as `fullPagePaths`.
   */
  headerlessPaths?: string[]

  /**
   * Optional list of the OAuth providers that the login, register and settings pages
   * may offer. The skeleton only shows those that the API has credentials for.
   * Unset: every provider the API has credentials for. Empty: none.
   */
  oauthProviders?: Array<'google' | 'github'>

  /**
   * Shell overrides for different areas (alternative to specific overrides).
   * If not provided, default shells are used.
   * @deprecated Use AppShell, adminOverride, authOverride instead.
   */
  shells?: ShellOverride[]

  /**
   * Called when design is registered.
   * Use for any initialization.
   */
  onRegister?(): void | Promise<void>

  /**
   * Optional app-level providers wrapper (SPEC EXTENSION).
   *
   * Wraps the entire app with plugin-specific context providers.
   * Rendered above AuthProvider/DesignProvider/NavigationProvider.
   *
   * Use this for providers that need to wrap the entire app, not just
   * the content area (which is handled by AppShell).
   *
   * Example use cases:
   * - RouterProvider (for framework-agnostic routing)
   * - ThemeProvider (for CSS variables at document level)
   * - Plugin-specific global contexts
   *
   * The skeleton provides a FrameworkContext with Next.js primitives
   * (router, Link, Image) that can be consumed via useFramework() hook.
   */
  AppProviders?: (props: AppProvidersProps) => unknown
}

/**
 * Type guard for AppDesign.
 * Validates all required fields per spec §2.1.
 */
export function isAppDesign(obj: unknown): obj is AppDesign {
  if (!obj || typeof obj !== 'object') return false
  const design = obj as Record<string, unknown>
  return (
    typeof design.designId === 'string' &&
    typeof design.displayName === 'string' &&
    typeof design.appTokens === 'function' &&
    typeof design.navBaseline === 'function' &&
    typeof design.AppShell === 'function' &&
    (design.skeletonTranslations === undefined ||
      (typeof design.skeletonTranslations === 'object' && design.skeletonTranslations !== null)) &&
    (design.pluginTranslations === undefined ||
      (typeof design.pluginTranslations === 'object' && design.pluginTranslations !== null))
  )
}

/**
 * Validate that ThemeTokens has required cssVars.
 */
export function validateThemeTokens(tokens: ThemeTokens): { valid: boolean; errors: string[] } {
  const errors: string[] = []

  if (!tokens.cssVars || typeof tokens.cssVars !== 'object') {
    errors.push('ThemeTokens.cssVars is required (per spec §2.1)')
  } else if (Object.keys(tokens.cssVars).length === 0) {
    errors.push('ThemeTokens.cssVars must contain at least one CSS variable')
  }

  return { valid: errors.length === 0, errors }
}
