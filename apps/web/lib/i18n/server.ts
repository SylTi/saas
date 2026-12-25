import { cookies, headers } from 'next/headers'
import { translatePlugin, type PluginTranslations } from '@saas/plugins-core'
import { loadMainAppDesign } from '@saas/config/main-app'
import { DEFAULT_LOCALE, LOCALE_COOKIE_NAME } from '@/lib/i18n/constants'
import { registerSkeletonTranslations } from '@/lib/i18n/skeleton-catalog'
import { isSafeMode } from '@/lib/server/safe-mode'

let skeletonRegistration: Promise<void> | null = null

function normalizeLocale(value: string | undefined): string {
  const normalized = (value ?? '').trim().toLowerCase()
  return normalized.length > 0 ? normalized : DEFAULT_LOCALE
}

function resolveAcceptLanguageLocale(value: string | null): string | null {
  if (!value) {
    return null
  }

  const first = value
    .split(',')
    .map((chunk) => chunk.trim())
    .find((chunk) => chunk.length > 0)

  if (!first) {
    return null
  }

  const language = first.split(';')[0]?.trim()
  return language ? normalizeLocale(language) : null
}

/**
 * Skeleton wording overrides of the main-app design.
 * None in safe mode or when the design fails to load.
 */
export async function getSkeletonTranslationOverrides(): Promise<PluginTranslations | undefined> {
  if (isSafeMode()) {
    return undefined
  }
  try {
    return (await loadMainAppDesign()).skeletonTranslations
  } catch {
    return undefined
  }
}

export async function getServerLocale(): Promise<string> {
  const cookieStore = await cookies()
  const cookieLocale = cookieStore.get(LOCALE_COOKIE_NAME)?.value
  if (cookieLocale) {
    return normalizeLocale(cookieLocale)
  }

  const headerStore = await headers()
  const acceptLanguage = headerStore.get('accept-language')
  return resolveAcceptLanguageLocale(acceptLanguage) ?? DEFAULT_LOCALE
}

export async function getServerI18n(
  namespace: string = 'skeleton'
): Promise<{
  locale: string
  t: (key: string, values?: Record<string, string | number>, defaultValue?: string) => string
}> {
  if (namespace === 'skeleton') {
    skeletonRegistration ??= getSkeletonTranslationOverrides().then(registerSkeletonTranslations)
    await skeletonRegistration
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
