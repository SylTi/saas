/**
 * Main App Design Loader (Client)
 *
 * Resolves the configured main-app plugin client design.
 * Supports modules exporting either `clientDesign` or `design`.
 */

import { isAppDesign, registerPluginTranslations, type AppDesign, type PluginTranslations } from '@saas/plugins-core'
import { getMainAppPluginId } from './plugins.config.js'
import { mainAppClientModule } from './plugins.main-app.client.js'

type MainAppClientModule = {
  clientDesign?: unknown
  design?: unknown
  translations?: PluginTranslations
}

let cachedClientDesign: AppDesign | null = null

function resolveMainAppClientDesign(): AppDesign {
  const pluginId = getMainAppPluginId()
  const module = mainAppClientModule as MainAppClientModule

  if (module.translations) {
    registerPluginTranslations(pluginId, module.translations)
  }

  if (isAppDesign(module.clientDesign)) {
    return module.clientDesign
  }

  if (isAppDesign(module.design)) {
    return module.design
  }

  throw new Error(
    `Main-app plugin "${pluginId}" must export a valid "clientDesign" or "design" object`
  )
}

/**
 * Get the main-app client design synchronously.
 * Throws when the main-app client module has no valid design export.
 */
export function getMainAppClientDesign(): AppDesign {
  if (!cachedClientDesign) {
    cachedClientDesign = resolveMainAppClientDesign()
  }
  return cachedClientDesign
}

export async function loadMainAppClientDesign(): Promise<AppDesign> {
  return getMainAppClientDesign()
}

export function resetMainAppClientDesignCacheForTests(): void {
  cachedClientDesign = null
}
