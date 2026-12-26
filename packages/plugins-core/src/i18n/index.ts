import type { PluginTranslations, TranslationCatalog, TranslateOptions } from '../types/i18n.js'
import type { NavLabelKey } from '../types/navigation.js'
import { BASE_LOCALE, getDefaultLocale } from './locales.js'

export * from './locales.js'

type LocaleListener = (locale: string) => void

const LOCALE_SPLIT_PATTERN = /[-_]/
const INTERPOLATION_PATTERN = /\{(\w+)\}/g

const translationRegistry = new Map<string, Map<string, TranslationCatalog>>()
const localeListeners = new Set<LocaleListener>()

/** Null until a locale is set: until then the active locale is the app's default locale. */
let activeLocale: string | null = null

function normalizeLocale(locale: string | null | undefined): string {
  const normalized = (locale ?? '').trim().toLowerCase()
  return normalized.length > 0 ? normalized : getDefaultLocale()
}

function resolveLocaleCandidates(locale: string): string[] {
  const normalized = normalizeLocale(locale)
  const [language] = normalized.split(LOCALE_SPLIT_PATTERN)
  if (!language || language === normalized) {
    return [normalized, BASE_LOCALE]
  }
  return [normalized, language, BASE_LOCALE]
}

function interpolate(template: string, values?: Record<string, string | number>): string {
  if (!values) {
    return template
  }

  return template.replace(INTERPOLATION_PATTERN, (_match, token: string) => {
    const value = values[token]
    return value === undefined ? `{${token}}` : String(value)
  })
}

function ensureEnglishCatalog(pluginId: string, translations: PluginTranslations): void {
  const hasEnglish = Object.keys(translations).some((locale) => normalizeLocale(locale) === BASE_LOCALE)
  if (!hasEnglish) {
    throw new Error(`Plugin "${pluginId}" must provide an "en" translation catalog`)
  }
}

export function registerPluginTranslations(pluginId: string, translations: PluginTranslations): void {
  ensureEnglishCatalog(pluginId, translations)

  const localeMap = new Map<string, TranslationCatalog>()
  for (const [locale, catalog] of Object.entries(translations)) {
    localeMap.set(normalizeLocale(locale), { ...catalog })
  }

  translationRegistry.set(pluginId, localeMap)
}

export function hasPluginTranslations(pluginId: string): boolean {
  return translationRegistry.has(pluginId)
}

export function listTranslationNamespaces(): string[] {
  return Array.from(translationRegistry.keys()).sort()
}

export function getActiveLocale(): string {
  return activeLocale ?? getDefaultLocale()
}

export function setActiveLocale(locale: string): void {
  const nextLocale = normalizeLocale(locale)
  if (nextLocale === getActiveLocale()) {
    activeLocale = nextLocale
    return
  }

  activeLocale = nextLocale
  for (const listener of localeListeners) {
    listener(nextLocale)
  }
}

export function subscribeToLocale(listener: LocaleListener): () => void {
  localeListeners.add(listener)
  return () => {
    localeListeners.delete(listener)
  }
}

export function resolvePluginCatalog(pluginId: string, locale?: string): TranslationCatalog | null {
  const localeMap = translationRegistry.get(pluginId)
  if (!localeMap) {
    return null
  }

  const candidates = resolveLocaleCandidates(locale ?? getActiveLocale())
  for (const candidate of candidates) {
    const catalog = localeMap.get(candidate)
    if (catalog) {
      return catalog
    }
  }

  return null
}

export function translatePlugin(
  pluginId: string,
  key: string,
  options: TranslateOptions = {}
): string {
  const localizedCatalog = resolvePluginCatalog(pluginId, options.locale)
  const englishCatalog = resolvePluginCatalog(pluginId, BASE_LOCALE)
  const template = localizedCatalog?.[key] ?? englishCatalog?.[key] ?? options.defaultValue ?? key
  return interpolate(template, options.values)
}

/**
 * Resolve the label of a navigation item or section for a locale.
 * Falls back to the label when it has no key, when the catalog is not registered,
 * or when a plugin filter replaced the label and the key no longer describes it.
 */
export function translateNavLabel(
  entry: { label: string; labelKey?: NavLabelKey },
  locale?: string
): string {
  if (!entry.labelKey) {
    return entry.label
  }

  const { namespace, key } = entry.labelKey
  if (translatePlugin(namespace, key, { locale: BASE_LOCALE }) !== entry.label) {
    return entry.label
  }
  return translatePlugin(namespace, key, { locale })
}
