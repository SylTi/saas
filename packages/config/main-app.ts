/**
 * Main App Design Loader (Server)
 *
 * Resolves the configured main-app plugin design at runtime.
 * This avoids hardcoding a specific package such as @plugins/main-app.
 */

import { isAppDesign, resolveDesignDefaultLocale, setDefaultLocale, type AppDesign } from '@saas/plugins-core'
import { getMainAppPluginId, importMainAppServer } from './plugins.config.js'

let cachedDesignPromise: Promise<AppDesign> | null = null

async function resolveMainAppDesign(): Promise<AppDesign> {
  const module = await importMainAppServer()
  if (!isAppDesign(module.design)) {
    throw new Error(`Main-app plugin "${getMainAppPluginId()}" does not export a valid "design" object`)
  }

  setDefaultLocale(resolveDesignDefaultLocale(module.design))
  return module.design
}

export async function loadMainAppDesign(): Promise<AppDesign> {
  if (!cachedDesignPromise) {
    cachedDesignPromise = resolveMainAppDesign()
  }
  return cachedDesignPromise
}

export function resetMainAppDesignCacheForTests(): void {
  cachedDesignPromise = null
}
