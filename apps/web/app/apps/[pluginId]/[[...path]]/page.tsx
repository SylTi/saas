/**
 * Plugin UI Host Route
 *
 * Catch-all route for hosting plugin UIs at /apps/[pluginId]/[[...path]].
 * This allows plugins to define their own routes under their namespace.
 *
 * Per spec section 5.1: Core provides one catch-all that loads plugin "app module"
 * from the static loader map and renders plugin pages.
 *
 * Current plugin format:
 * - Plugins export functions (register, filters) not React components
 * - Tier B plugins have server routes at /api/v1/apps/:pluginId/*
 * - This UI host is for future plugin-provided UI modules
 *
 * To add UI to a plugin:
 * 1. Export a default React component from the client entrypoint
 * 2. Component receives { path: string } prop for routing
 */

import { notFound } from 'next/navigation'
import { loadClientPluginManifest, hasClientEntrypoint } from '@saas/config/plugins/client'
import Link from 'next/link'
import { Suspense } from 'react'
import { getServerI18n } from '@/lib/i18n/server'
import { getHomePath } from '@/lib/server/home-path'
import { loadPluginModule } from '@/lib/server/load-plugin-module'
import { isSafeMode } from '@/lib/server/safe-mode'

interface PluginPageProps {
  params: Promise<{
    pluginId: string
    path?: string[]
  }>
}

/**
 * Plugin host page.
 * Renders the appropriate plugin UI based on pluginId and path.
 *
 * Uses the static loader map from @saas/config per spec section 4.1.
 */
export default async function PluginPage({ params }: PluginPageProps): Promise<React.ReactNode> {
  const { pluginId, path = [] } = await params
  const { t } = await getServerI18n('skeleton')

  // Safe mode: disable all plugin UIs
  if (isSafeMode()) {
    return (
      <div className="container mx-auto py-8">
        <div className="rounded-lg border bg-destructive/10 p-6">
          <h1 className="text-2xl font-semibold mb-4">{t('plugin.safeModeTitle')}</h1>
          <p className="text-muted-foreground">
            {t('plugin.safeModeMessage')}
          </p>
        </div>
      </div>
    )
  }

  // Load plugin manifest from the static registry
  const manifest = await loadClientPluginManifest(pluginId)
  if (!manifest) {
    notFound()
  }

  // Tier A/B/C and main-app plugins can provide client UI modules.
  if (
    manifest.tier !== 'A' &&
    manifest.tier !== 'B' &&
    manifest.tier !== 'C' &&
    manifest.tier !== 'main-app'
  ) {
    notFound()
  }

  const fullPath = path.length > 0 ? `/${path.join('/')}` : '/'

  // Check if plugin has a client entrypoint with UI
  if (!hasClientEntrypoint(pluginId)) {
    // Plugin exists but doesn't have client-side UI
    return (
      <div className="container mx-auto py-8">
        <div className="rounded-lg border bg-card p-6">
          <h1 className="text-2xl font-semibold mb-4">
            {manifest.displayName || manifest.pluginId}
          </h1>
          <p className="text-muted-foreground mb-4">
            {t('plugin.noUiMessage')}
          </p>
          {(manifest.tier === 'B' || manifest.tier === 'C') && (
            <p className="text-sm text-muted-foreground">
              {t('plugin.noUiExtended')}
            </p>
          )}
          <div className="mt-6">
            <Link href={await getHomePath()} className="text-primary hover:underline">
              ← {t('plugin.backToDashboard')}
            </Link>
          </div>
        </div>
      </div>
    )
  }

  // Load plugin module (async work done outside JSX construction)
  const loadResult = await loadPluginModule(pluginId, 'PluginPage')

  if (loadResult.status === 'loaded') {
    // A default export is the plugin app component; matchPage is the page registry
    // contract of main-app plugins
    const { default: PluginApp, matchPage } = loadResult.module

    if (PluginApp && typeof PluginApp === 'function') {
      return <PluginApp path={fullPath} />
    }

    if (matchPage && typeof matchPage === 'function') {
      const pageMatch = matchPage(fullPath)
      if (!pageMatch) {
        notFound()
      }

      const MatchedPage = pageMatch.component
      return (
        <Suspense fallback={<div className="container mx-auto py-8">{t('plugin.loading')}</div>}>
          <MatchedPage params={pageMatch.params} />
        </Suspense>
      )
    }

    // Plugin loaded but doesn't export a UI component
    // This is expected for current plugins - they export hooks/filters, not UI
    return (
      <div className="container mx-auto py-8">
        <div className="rounded-lg border bg-card p-6">
          <h1 className="text-2xl font-semibold mb-4">
            {manifest.displayName || manifest.pluginId}
          </h1>
          <p className="text-muted-foreground mb-4">
            {t('plugin.version', { version: manifest.version })}
          </p>
          <p className="text-sm text-muted-foreground mb-4">
            {t('plugin.integratedMessage')}
          </p>
          <div className="mt-6">
            <Link href={await getHomePath()} className="text-primary hover:underline">
              ← {t('plugin.backToDashboard')}
            </Link>
          </div>
        </div>
      </div>
    )
  }

  // Error case - SECURITY: Don't expose runtime error details to end users
  // Only show a generic message - details are in server logs with error ID
  return (
    <div className="container mx-auto py-8">
      <div className="rounded-lg border bg-destructive/10 p-6">
        <h1 className="text-2xl font-semibold mb-4">{t('plugin.errorTitle')}</h1>
        <p className="text-muted-foreground">
          {t('plugin.errorMessage')}
        </p>
        <p className="text-xs text-muted-foreground mt-2">
          {t('plugin.errorId', { id: loadResult.errorId })}
        </p>
      </div>
    </div>
  )
}
