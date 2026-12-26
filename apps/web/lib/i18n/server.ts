import { cookies, headers } from 'next/headers'
import { cache } from 'react'
import {
  hasPluginTranslations,
  getDefaultLocale,
  registerPluginTranslations,
  resolveLocale,
  translatePlugin,
  type PluginTranslations,
  type SupportedLocale,
} from '@saas/plugins-core'
import { loadMainAppDesign } from '@saas/config/main-app'
import { LOCALE_COOKIE_NAME } from '@/lib/i18n/constants'
import { SKELETON_TRANSLATIONS } from '@/lib/i18n/skeleton-translations'

function ensureTranslations(namespace: string, translations: PluginTranslations): void {
  if (hasPluginTranslations(namespace)) {
    return
  }
  registerPluginTranslations(namespace, translations)
}

/**
 * App default locale. Loading the main-app design applies its `defaultLocale`;
 * when the design fails to load, the default locale stays the base locale.
 */
export const getAppDefaultLocale = cache(async (): Promise<SupportedLocale> => {
  try {
    await loadMainAppDesign()
  } catch (error) {
    console.error('[i18n] Failed to load the main-app design, using the base default locale:', error)
  }
  return getDefaultLocale()
})

export async function getServerLocale(): Promise<SupportedLocale> {
  await getAppDefaultLocale()
  const cookieStore = await cookies()
  const headerStore = await headers()
  return resolveLocale({
    cookie: cookieStore.get(LOCALE_COOKIE_NAME)?.value,
    acceptLanguage: headerStore.get('accept-language'),
  })
}

export async function getServerI18n(
  namespace: string = 'skeleton'
): Promise<{
  locale: string
  t: (key: string, values?: Record<string, string | number>, defaultValue?: string) => string
}> {
  if (namespace === 'skeleton') {
    ensureTranslations('skeleton', SKELETON_TRANSLATIONS)
  }

  const locale = await getServerLocale()
  const t = (key: string, values?: Record<string, string | number>, defaultValue?: string): string =>
    translatePlugin(namespace, key, {
      locale,
      values,
      defaultValue,
    })

  return { locale, t }
}
