import { cookies, headers } from 'next/headers'
import { cache } from 'react'
import {
  getDefaultLocale,
  resolveLocale,
  translatePlugin,
  type PluginTranslations,
  type SupportedLocale,
} from '@saas/plugins-core'
import { loadMainAppDesign } from '@saas/config/main-app'
import { getMainAppPluginId } from '@saas/config/plugins/client'
import { LOCALE_COOKIE_NAME } from '@/lib/i18n/constants'
import { registerSkeletonTranslations } from '@/lib/i18n/skeleton-catalog'
import { isSafeMode } from '@/lib/server/safe-mode'

let skeletonRegistration: Promise<void> | null = null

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

const checkedPluginOverrides = new WeakMap<
  Record<string, PluginTranslations>,
  Record<string, PluginTranslations>
>()

/**
 * The overrides without the namespaces that have their own wording: the skeleton
 * (`skeletonTranslations`) and the main app, which owns its catalog. Logged once per design.
 */
function withoutReservedNamespaces(
  overrides: Record<string, PluginTranslations>
): Record<string, PluginTranslations> {
  const checked = checkedPluginOverrides.get(overrides)
  if (checked) {
    return checked
  }
  const reasons: Record<string, string> = {
    skeleton: 'use skeletonTranslations',
    [getMainAppPluginId()]: "edit the main app's own translations",
  }
  const allowed = { ...overrides }
  for (const [namespace, reason] of Object.entries(reasons)) {
    if (namespace in allowed) {
      delete allowed[namespace]
      console.error(`[main-app] Ignoring pluginTranslations["${namespace}"]: ${reason}`)
    }
  }
  checkedPluginOverrides.set(overrides, allowed)
  return allowed
}

/**
 * Plugin wording overrides of the main-app design (`pluginTranslations`), by namespace.
 * None in safe mode or when the design fails to load. The server registration and the
 * client provider both read them here, so they apply the same overrides.
 */
export async function getPluginTranslationOverrides(): Promise<
  Record<string, PluginTranslations> | undefined
> {
  if (isSafeMode()) {
    return undefined
  }
  let overrides: Record<string, PluginTranslations> | undefined
  try {
    overrides = (await loadMainAppDesign()).pluginTranslations
  } catch {
    return undefined
  }
  return overrides && withoutReservedNamespaces(overrides)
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
