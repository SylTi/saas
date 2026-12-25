import { registerPluginTranslations, type PluginTranslations } from '@saas/plugins-core'
import { SKELETON_TRANSLATIONS } from '@/lib/i18n/skeleton-translations'

/**
 * Registers the `skeleton` namespace: the core catalogs with the main-app design
 * overrides (AppDesign.skeletonTranslations) merged over them, key by key, per locale.
 */
export function registerSkeletonTranslations(overrides?: PluginTranslations): void {
  const catalogs: PluginTranslations = { ...SKELETON_TRANSLATIONS }
  for (const [locale, catalog] of Object.entries(overrides ?? {})) {
    const key = locale.trim().toLowerCase()
    catalogs[key] = { ...catalogs[key], ...catalog }
  }
  registerPluginTranslations('skeleton', catalogs)
}
