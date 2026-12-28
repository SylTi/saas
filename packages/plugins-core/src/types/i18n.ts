/**
 * Plugin i18n Types
 *
 * Plugins own their translation catalogs.
 * Core runtime resolves locale fallback and interpolation.
 */

export type TranslationValue = string

/**
 * Flat message catalog for a locale.
 * Key format is plugin-defined (for example: "ui.save").
 */
export type TranslationCatalog = Record<string, TranslationValue>

/**
 * Locale -> catalog map for a plugin namespace.
 * An "en" catalog is mandatory.
 */
export type PluginTranslations = Record<string, TranslationCatalog>

export interface TranslateOptions {
  locale?: string
  values?: Record<string, string | number>
  defaultValue?: string
}

/**
 * Where to find the translation of a text a plugin declares, such as an auth token scope label:
 * a key of a registered catalog. The plain text stays the fallback.
 */
export interface TranslationRef {
  /** Translation namespace: the ID of the plugin that owns the catalog (e.g., 'main-app') */
  namespace: string
  /** Key in that catalog (e.g., 'scopes.notesRead') */
  key: string
}
