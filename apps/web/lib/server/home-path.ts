import { loadMainAppDesign } from '@saas/config/main-app'
import { DEFAULT_HOME_PATH, isValidHomePath } from '@/lib/home-path'
import { isSafeMode } from '@/lib/server/safe-mode'

/**
 * The signed-in home: the main-app design's `homePath` when it is valid,
 * otherwise `/dashboard`. Safe mode ignores the design.
 */
export async function getHomePath(): Promise<string> {
  if (isSafeMode()) {
    return DEFAULT_HOME_PATH
  }

  let homePath: unknown
  try {
    homePath = (await loadMainAppDesign()).homePath
  } catch (error) {
    console.error('[main-app] Using the default home path: the design failed to load:', error)
    return DEFAULT_HOME_PATH
  }

  if (homePath === undefined) {
    return DEFAULT_HOME_PATH
  }
  if (!isValidHomePath(homePath)) {
    console.error(
      `[main-app] Ignoring design.homePath ${JSON.stringify(homePath)}: use a same-site path outside the auth and admin pages`
    )
    return DEFAULT_HOME_PATH
  }
  return homePath
}
