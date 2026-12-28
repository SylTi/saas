'use client'

import { useState, type ReactNode, type ComponentType } from 'react'
import { usePathname } from 'next/navigation'
import type { UserDTO } from '@saas/shared'
import type { AppDesign, PluginTranslations, SupportedLocale } from '@saas/plugins-core'
import { AuthProvider } from '@/contexts/auth-context'
import { DesignProvider } from '@/contexts/design-context'
import { NavigationProvider } from '@/contexts/navigation-context'
import { FrameworkProvider, FrameworkAuthSync } from '@/contexts/framework-context'
import { I18nProvider } from '@/contexts/i18n-context'
import { HomePathProvider } from '@/contexts/home-path-context'
import { ShellWrapper } from '@/components/shells/shell-wrapper'
import { Header } from '@/components/header'
import { DocumentTitle } from '@/components/document-title'
import { SessionErrorNotice } from '@/components/session-error-notice'
import { getMainAppClientDesign } from '@saas/config/main-app/client'
import { type Theme } from '@/lib/theme-config'
import { matchesPathPattern } from '@/lib/routing/path-pattern'

/**
 * Type for plugin's AppProviders component.
 * The design type uses `unknown` for React.ReactNode to stay framework-agnostic,
 * but we know it's actually a React component in this context.
 */
type PluginAppProvidersComponent = ComponentType<{ children: ReactNode }>

/**
 * Props for Providers component.
 */
interface ProvidersProps {
  siteTitle: string
  /** Main-app public pages, whose metadata gives the document title */
  mainAppPublicPaths?: string[]
  /** Signed-in home resolved on the server */
  homePath: string
  /** Page content to be wrapped by ShellWrapper */
  children: ReactNode
  initialHasUserInfoCookie?: boolean
  initialUserRole?: UserDTO['role'] | null
  /**
   * Server-side safe mode status.
   * Passed from layout.tsx which checks SAFE_MODE env var.
   * When true, design overrides are disabled for safety.
   */
  serverSafeMode?: boolean
  /**
   * Initial theme from cookie.
   * Passed from layout.tsx to avoid hydration mismatch.
   */
  initialTheme?: Theme
  /**
   * Locale resolved by the server for this request.
   */
  initialLocale?: SupportedLocale
  /**
   * App default locale chosen by the main-app design.
   */
  defaultLocale?: SupportedLocale
  /**
   * Skeleton wording overrides of the main-app design, resolved on the server.
   */
  skeletonTranslations?: PluginTranslations
  /**
   * Plugin wording overrides of the main-app design, by namespace, resolved on the server.
   */
  pluginTranslations?: Record<string, PluginTranslations>
  /** Design `fullPagePaths`, read on the server: no header, no shell. */
  fullPagePaths?: string[]
  /** Design `headerlessPaths`, read on the server: shell but no header. */
  headerlessPaths?: string[]
}

/**
 * Combined providers wrapper component.
 * Wraps children with all necessary context providers.
 *
 * Provider hierarchy (per spec §2.6):
 * 1. FrameworkProvider (skeleton) - Next.js primitives
 * 2. AuthProvider (skeleton) - Authentication state
 * 3. FrameworkAuthSync (skeleton) - Adds the auth bridge (usePluginAuth) to the framework context
 * 4. AppProviders (plugin, optional) - Plugin's app-level providers, can use usePluginAuth()
 * 5. DesignProvider (skeleton) - Theme tokens
 * 6. NavigationProvider (skeleton) - Navigation model
 * 7. AppShell (plugin via ShellWrapper) - Content area shell
 *
 * Layout structure:
 * - Header: Outside ShellWrapper but inside NavigationProvider (needs nav context)
 * - ShellWrapper: Only wraps page content, applies area-specific layouts
 * - fullPagePaths: page rendered without Header, NavigationProvider and ShellWrapper
 * - headerlessPaths: page rendered without Header
 *
 * Safe mode:
 * - serverSafeMode comes from server's SAFE_MODE env var check
 * - When enabled, AppProviders is skipped and design overrides are disabled
 * - Ensures app remains accessible if AppProviders breaks
 */
export function Providers(props: ProvidersProps): React.ReactElement {
  const {
    children,
    initialHasUserInfoCookie = false,
    initialUserRole = null,
    initialLocale,
    defaultLocale,
    serverSafeMode,
    skeletonTranslations,
    pluginTranslations,
    fullPagePaths = [],
    headerlessPaths = [],
  } = props

  const pathname = usePathname()

  // Resolved during the first render so server and client render the design
  // from the start, and the provider tree never changes shape afterwards.
  const [clientDesign] = useState<AppDesign | null>(() => {
    if (serverSafeMode) {
      return null
    }

    try {
      return getMainAppClientDesign()
    } catch (error: unknown) {
      console.error('[Providers] Failed to load main-app client design:', error)
      return null
    }
  })

  // Get plugin's AppProviders if available (cast from unknown to proper React type)
  const PluginAppProviders = !serverSafeMode && clientDesign?.AppProviders
    ? (clientDesign.AppProviders as PluginAppProvidersComponent)
    : undefined

  // Providers below the plugin's AppProviders
  const appContent = (
    <DesignProvider design={clientDesign} serverSafeMode={serverSafeMode}>
      {matchesPathPattern(pathname, fullPagePaths) ? children : (
        <NavigationProvider>
          {/* Header needs NavigationContext but must be OUTSIDE ShellWrapper */}
          {!matchesPathPattern(pathname, headerlessPaths) && <Header />}
          {/* Only page content goes through ShellWrapper for area-specific layouts */}
          <ShellWrapper>
            {children}
          </ShellWrapper>
        </NavigationProvider>
      )}
    </DesignProvider>
  )

  return (
    <I18nProvider
      initialLocale={initialLocale}
      defaultLocale={defaultLocale}
      skeletonTranslations={skeletonTranslations}
      pluginTranslations={pluginTranslations}
    >
      <DocumentTitle siteTitle={props.siteTitle} pagesWithOwnTitle={props.mainAppPublicPaths} />
      <HomePathProvider value={props.homePath}>
        <FrameworkProvider>
          <AuthProvider
            initialHasUserInfoCookie={initialHasUserInfoCookie}
            initialUserRole={initialUserRole}
          >
            <SessionErrorNotice />
            <FrameworkAuthSync>
              {PluginAppProviders ? (
                <PluginAppProviders>
                  {appContent}
                </PluginAppProviders>
              ) : (
                appContent
              )}
            </FrameworkAuthSync>
          </AuthProvider>
        </FrameworkProvider>
      </HomePathProvider>
    </I18nProvider>
  )
}
