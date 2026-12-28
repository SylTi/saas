import type {
  PluginTranslations,
  TranslationCatalog,
  TranslateOptions,
  TranslationRef,
} from '../types/i18n.js'
import type { NavLabelKey } from '../types/navigation.js'
import { BASE_LOCALE, getDefaultLocale } from './locales.js'

export * from './locales.js'

type LocaleListener = (locale: string) => void
type TranslationsListener = () => void

const LOCALE_SPLIT_PATTERN = /[-_]/
const INTERPOLATION_PATTERN = /\{(\w+)\}/g

const translationRegistry = new Map<string, Map<string, TranslationCatalog>>()
/** The catalogs as each plugin registered them, before the overrides */
const registeredTranslations = new Map<string, PluginTranslations>()
/** Wording overrides of the main-app design, by namespace (AppDesign.pluginTranslations) */
const NO_OVERRIDES: Record<string, PluginTranslations> = {}
let translationOverrides = NO_OVERRIDES
const localeListeners = new Set<LocaleListener>()
const translationsListeners = new Set<TranslationsListener>()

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

/** Store the catalogs of a namespace with the overrides merged over them, key by key, per locale */
function storeCatalogs(pluginId: string, translations: PluginTranslations): void {
  const localeMap = new Map<string, TranslationCatalog>()
  for (const [locale, catalog] of Object.entries(translations)) {
    localeMap.set(normalizeLocale(locale), { ...catalog })
  }
  for (const [locale, catalog] of Object.entries(translationOverrides[pluginId] ?? {})) {
    const normalized = normalizeLocale(locale)
    localeMap.set(normalized, { ...localeMap.get(normalized), ...catalog })
  }

  translationRegistry.set(pluginId, localeMap)
}

function notifyTranslationsChanged(): void {
  for (const listener of translationsListeners) {
    listener()
  }
}

export function registerPluginTranslations(pluginId: string, translations: PluginTranslations): void {
  ensureEnglishCatalog(pluginId, translations)
  registeredTranslations.set(pluginId, translations)
  storeCatalogs(pluginId, translations)
  notifyTranslationsChanged()
}

/**
 * Listen to changes of the catalogs: a plugin registers its catalogs or the overrides change.
 * Components that render catalog texts subscribe to show the catalogs that arrive after them.
 */
export function subscribeToTranslations(listener: TranslationsListener): () => void {
  translationsListeners.add(listener)
  return () => {
    translationsListeners.delete(listener)
  }
}

/**
 * Set the wording overrides of the main-app design (AppDesign.pluginTranslations): by
 * namespace, then per locale, key → text. They are merged key by key over the catalogs the
 * plugins register, before or after this call; missing keys keep the plugin's text.
 */
export function setPluginTranslationOverrides(
  overrides: Record<string, PluginTranslations> | undefined
): void {
  // The server sets the same design object on every plugin page: nothing to merge again
  const next = overrides ?? NO_OVERRIDES
  if (next === translationOverrides) {
    return
  }
  translationOverrides = next
  for (const [pluginId, translations] of registeredTranslations) {
    storeCatalogs(pluginId, translations)
  }
  notifyTranslationsChanged()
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

/** Base-locale text of a key as the plugin registered it, before the overrides */
function registeredBaseText(namespace: string, key: string): string | undefined {
  const translations = registeredTranslations.get(namespace) ?? {}
  const locale = Object.keys(translations).find((tag) => normalizeLocale(tag) === BASE_LOCALE)
  return locale === undefined ? undefined : translations[locale]?.[key]
}

/**
 * Resolve the label of a navigation item or section for a locale.
 * Falls back to the label when it has no key, when the catalog is not registered,
 * or when a plugin filter replaced the label and the key no longer describes it.
 * The label is compared with the plugin's own English text, so that an `en` override of
 * the main-app design (AppDesign.pluginTranslations) still applies.
 */
export function translateNavLabel(
  entry: { label: string; labelKey?: NavLabelKey },
  locale?: string
): string {
  if (!entry.labelKey) {
    return entry.label
  }

  const { namespace, key } = entry.labelKey
  if (registeredBaseText(namespace, key) !== entry.label) {
    return entry.label
  }
  return translatePlugin(namespace, key, { locale })
}

/**
 * Resolve a text a plugin declares as plain text with an optional catalog key, such as the
 * label of an auth token scope: the key in the catalog of `locale` (then of its language), of
 * the app's default locale, of the base locale, then the plain text.
 */
export function translateDeclaredText<T extends string | null | undefined>(
  text: T,
  textKey: TranslationRef | null | undefined,
  locale?: string
): string | T {
  const localeMap = textKey ? translationRegistry.get(textKey.namespace) : undefined
  if (!textKey || !localeMap) {
    return text
  }

  // The requested locale and its language, without the base locale that ends the list
  const requested = resolveLocaleCandidates(locale ?? getActiveLocale()).slice(0, -1)
  for (const candidate of new Set([...requested, getDefaultLocale(), BASE_LOCALE])) {
    const translated = localeMap.get(candidate)?.[textKey.key]
    if (translated) {
      return translated
    }
  }
  return text
}
