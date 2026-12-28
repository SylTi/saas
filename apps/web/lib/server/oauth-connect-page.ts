import { loadMainAppDesign } from '@saas/config/main-app'
import { hasTierCFeatures } from '@saas/plugins-core'
import { getRegisteredClientPluginIds, loadClientPluginManifest } from '@saas/config/plugins/client'
import { loadPluginModule, type PluginClientModule } from '@/lib/server/load-plugin-module'
import { isAllowedPublicPagePath } from '@/lib/server/main-app-public-paths'
import { isSafeMode } from '@/lib/server/safe-mode'

export const DEFAULT_OAUTH_CONNECT_PATH = '/oauth/authorize'

export type OAuthConnectPage = NonNullable<PluginClientModule['OAuthConnectPage']>

/** `oauthConnectPath` of the main-app design, or the default when it is absent or invalid */
export async function getOAuthConnectPath(): Promise<string> {
  let declared: unknown
  try {
    declared = (await loadMainAppDesign()).oauthConnectPath
  } catch {
    return DEFAULT_OAUTH_CONNECT_PATH
  }
  if (declared === undefined) {
    return DEFAULT_OAUTH_CONNECT_PATH
  }
  if (!isAllowedPublicPagePath(declared) || declared === '/') {
    console.error(
      `[main-app] Ignoring oauthConnectPath ${JSON.stringify(declared)}: use a normalized path outside the host routes`
    )
    return DEFAULT_OAUTH_CONNECT_PATH
  }
  return declared
}

/** The Tier C or main-app plugin that runs the OAuth server: it serves its metadata document */
async function findOAuthServerPlugin(): Promise<string | null> {
  for (const pluginId of getRegisteredClientPluginIds()) {
    const manifest = await loadClientPluginManifest(pluginId)
    if (
      manifest?.wellKnown?.includes('oauth-authorization-server') &&
      hasTierCFeatures(manifest.tier)
    ) {
      return pluginId
    }
  }
  return null
}

/**
 * The connect page of the OAuth sign-in when `pathname` is its path, or null. It comes from
 * the client module of the plugin that runs the OAuth server.
 */
export async function matchOAuthConnectPage(pathname: string): Promise<OAuthConnectPage | null> {
  if (isSafeMode() || pathname !== (await getOAuthConnectPath())) {
    return null
  }
  const pluginId = await findOAuthServerPlugin()
  if (!pluginId) {
    return null
  }

  const loadResult = await loadPluginModule(pluginId, 'OAuthConnectPage')
  if (loadResult.status === 'error') {
    throw new Error(`The OAuth connect page failed to load [${loadResult.errorId}]`)
  }
  return loadResult.module.OAuthConnectPage ?? null
}
