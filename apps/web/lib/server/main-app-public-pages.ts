import type { Metadata } from 'next'
import { getMainAppPluginId } from '@saas/config/plugins/client'
import { loadPluginModule, type PublicPageMatch } from '@/lib/server/load-plugin-module'
import { getMainAppPublicPaths } from '@/lib/server/main-app-public-paths'

/**
 * The main-app page served at `pathname` without login, or null when the design
 * does not declare it or the plugin has no page for it.
 */
export async function matchMainAppPublicPage(pathname: string): Promise<PublicPageMatch | null> {
  if (!(await getMainAppPublicPaths()).includes(pathname)) {
    return null
  }

  const loadResult = await loadPluginModule(getMainAppPluginId(), 'MainAppPublicPage')
  if (loadResult.status === 'error') {
    throw new Error(`The main-app public page failed to load [${loadResult.errorId}]`)
  }

  return loadResult.module.matchPublicPage?.(pathname) ?? null
}

export async function getMainAppPublicPageMetadata(pathname: string): Promise<Metadata> {
  const page = await matchMainAppPublicPage(pathname)
  return (await page?.generateMetadata?.()) ?? {}
}
