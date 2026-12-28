import type { Metadata } from 'next'
import { clientPluginLoaders } from '@saas/config/plugins/client'
import {
  registerPluginTranslations,
  setPluginTranslationOverrides,
  type PluginTranslations,
} from '@saas/plugins-core'
import { getPluginTranslationOverrides } from '@/lib/i18n/server'

interface PageMatch {
  component: React.ComponentType<{ params: Record<string, string> }>
  params: Record<string, string>
}

/** A main-app page served at the site root without login */
export interface PublicPageMatch {
  component: React.ComponentType
  /** Title, description, Open Graph... of the page */
  generateMetadata?: () => Metadata | Promise<Metadata>
}

/** The exports of a plugin client entrypoint that host pages render. All are optional. */
export interface PluginClientModule {
  /** Plugin app component */
  default?: React.ComponentType<{ path: string }>
  /** Page shown without authentication */
  publicPage?: React.ComponentType<{ path: string }>
  /** Page registry of main-app plugins */
  matchPage?: (pathname: string) => PageMatch | null
  /** Root public pages of main-app plugins, for the paths listed in `design.publicPages` */
  matchPublicPage?: (pathname: string) => PublicPageMatch | null
  /**
   * Page where a signed-in user approves an OAuth client, at `design.oauthConnectPath`.
   * From the Tier C or main-app plugin that serves `/.well-known/oauth-authorization-server`
   */
  OAuthConnectPage?: React.ComponentType<{ query: Record<string, string> }>
}

export type PluginModuleLoad =
  | { status: 'loaded'; module: PluginClientModule }
  | { status: 'error'; errorId: string }

/**
 * Load the client module of a plugin and register its translations.
 *
 * A failure is logged under `logLabel` with an error ID. Show users only that ID.
 */
export async function loadPluginModule(
  pluginId: string,
  logLabel: string
): Promise<PluginModuleLoad> {
  const loader = clientPluginLoaders[pluginId]
  if (!loader) {
    return { status: 'error', errorId: `err_no_loader_${pluginId}` }
  }

  try {
    const pluginModule = await loader()
    const translations = (pluginModule as { translations?: unknown }).translations
    if (translations && typeof translations === 'object') {
      setPluginTranslationOverrides(await getPluginTranslationOverrides())
      registerPluginTranslations(pluginId, translations as PluginTranslations)
    }

    return { status: 'loaded', module: pluginModule as PluginClientModule }
  } catch (error) {
    const errorId = `err_${crypto.randomUUID().slice(0, 12)}`
    console.error(`[${logLabel}] Failed to load plugin "${pluginId}" [${errorId}]:`, error)
    return { status: 'error', errorId }
  }
}
