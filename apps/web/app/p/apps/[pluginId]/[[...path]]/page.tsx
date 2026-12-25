/**
 * Public Plugin Host Route
 *
 * Catch-all route for hosting public plugin UIs at /p/apps/[pluginId]/[[...path]].
 * Similar to the authenticated host at /apps/[pluginId]/[[...path]], but skips auth.
 * Uses /p/apps/ prefix to differentiate from other public pages.
 *
 * Loads plugin module, looks for `publicPage` export (component receiving `{ path: string }`).
 */

import { notFound } from 'next/navigation'
import { loadClientPluginManifest, hasClientEntrypoint } from '@saas/config/plugins/client'
import { Suspense } from 'react'
import { getServerI18n } from '@/lib/i18n/server'
import { loadPluginModule } from '@/lib/server/load-plugin-module'
import { isSafeMode } from '@/lib/server/safe-mode'

interface PublicPluginPageProps {
  params: Promise<{
    pluginId: string
    path?: string[]
  }>
}

/**
 * Public plugin host page.
 * Renders the publicPage export of a plugin without requiring authentication.
 */
export default async function PublicPluginPage({ params }: PublicPluginPageProps): Promise<React.ReactNode> {
  const { pluginId, path = [] } = await params
  const { t } = await getServerI18n('skeleton')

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

  const manifest = await loadClientPluginManifest(pluginId)
  if (!manifest) {
    notFound()
  }

  if (!hasClientEntrypoint(pluginId)) {
    notFound()
  }

  const fullPath = path.length > 0 ? `/${path.join('/')}` : '/'
  const loadResult = await loadPluginModule(pluginId, 'PublicPluginPage')

  if (loadResult.status === 'loaded') {
    const { publicPage: PublicApp } = loadResult.module
    if (!PublicApp || typeof PublicApp !== 'function') {
      notFound()
    }
    return (
      <Suspense fallback={<div className="container mx-auto py-8">{t('plugin.loading')}</div>}>
        <PublicApp path={fullPath} />
      </Suspense>
    )
  }

  // Error case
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
