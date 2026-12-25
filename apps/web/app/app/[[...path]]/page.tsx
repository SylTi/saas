/**
 * Main App Dispatcher Route
 *
 * Hosts the configured main-app plugin at /app/*.
 * Main-app plugin pages use /app paths.
 */

import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { getMainAppPluginId, loadClientPluginManifest, hasClientEntrypoint, clientPluginLoaders } from '@saas/config/plugins/client'
import { requireSessionUser } from '@/lib/server/require-session'
import { getServerI18n } from '@/lib/i18n/server'
import type { PluginClientModule } from '@/lib/server/load-plugin-module'
import { isSafeMode } from '@/lib/server/safe-mode'

interface MainAppDispatcherPageProps {
  params: Promise<{
    path?: string[]
  }>
}

export default async function MainAppDispatcherPage({
  params,
}: MainAppDispatcherPageProps): Promise<React.ReactNode> {
  const { t } = await getServerI18n('skeleton')

  if (isSafeMode()) {
    notFound()
  }

  const { path = [] } = await params
  const callbackPath = path.length > 0 ? `/app/${path.join('/')}` : '/app'
  const currentUser = await requireSessionUser(callbackPath)

  const workspaceKey = `${currentUser.id}:${currentUser.currentTenantId ?? 'none'}`
  const pluginId = getMainAppPluginId()
  const fullPath = path.length > 0 ? `/${path.join('/')}` : '/'

  const manifest = await loadClientPluginManifest(pluginId)
  if (!manifest) {
    notFound()
  }

  if (!hasClientEntrypoint(pluginId)) {
    notFound()
  }

  const loader = clientPluginLoaders[pluginId]
  if (!loader) {
    notFound()
  }

  const { default: PluginApp, matchPage } = (await loader()) as PluginClientModule

  if (PluginApp && typeof PluginApp === 'function') {
    return <PluginApp key={workspaceKey} path={fullPath} />
  }

  if (matchPage && typeof matchPage === 'function') {
    const pageMatch = matchPage(fullPath)
    if (!pageMatch) {
      notFound()
    }

    const MatchedPage = pageMatch.component
    return (
      <Suspense key={workspaceKey} fallback={<div className="container mx-auto py-8">{t('common.loading')}</div>}>
        <MatchedPage params={pageMatch.params} />
      </Suspense>
    )
  }

  notFound()
}
