import { SKELETON_TRANSLATIONS } from '../../lib/i18n/skeleton-translations'

/** Where the app sends a signed-in user after login. */
export async function getHomePath(): Promise<string> {
  // The single place to read the main-app design's home path once the design has one.
  return '/dashboard'
}

/** Brand name the header shows: the main-app design's appName, else the skeleton title. */
export async function getAppName(): Promise<string> {
  // Imported lazily: a static import makes Playwright load the ESM plugin packages as CommonJS.
  const { loadMainAppDesign } = await import('@saas/config/main-app')
  const design = await loadMainAppDesign()
  return design.appTokens().appName ?? SKELETON_TRANSLATIONS.en['home.title']
}
