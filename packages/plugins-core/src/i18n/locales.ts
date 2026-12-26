/**
 * Locales of the app and the app's default locale.
 *
 * This module owns the default locale: every fallback to "the app's language"
 * must read `getDefaultLocale()`. The main-app design chooses it with
 * `AppDesign.defaultLocale`; unset, it is `BASE_LOCALE`.
 */

/** Locales the skeleton ships catalogs for and that a visitor can choose. */
export const SUPPORTED_LOCALES = ['en', 'fr'] as const

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number]

/**
 * Locale of the catalog every translation namespace must ship.
 * It is the last catalog fallback and the source language of nav labels,
 * not the app's default locale.
 */
export const BASE_LOCALE: SupportedLocale = 'en'

const LOCALE_SPLIT_PATTERN = /[-_]/

let appDefaultLocale: SupportedLocale = BASE_LOCALE

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value)
}

/**
 * Map a locale tag to a supported locale: `' FR-ca '` gives `'fr'`.
 * Returns null when neither the tag nor its language is supported.
 */
export function matchSupportedLocale(value: string | null | undefined): SupportedLocale | null {
  const normalized = (value ?? '').trim().toLowerCase()
  if (isSupportedLocale(normalized)) {
    return normalized
  }
  const [language] = normalized.split(LOCALE_SPLIT_PATTERN)
  return isSupportedLocale(language) ? language : null
}

/**
 * First supported locale of an Accept-Language header, by preference (q) order.
 */
export function matchAcceptLanguage(header: string | null | undefined): SupportedLocale | null {
  if (!header) {
    return null
  }

  const ranges = header
    .split(',')
    .map((chunk, index) => {
      const [tag = '', ...params] = chunk.split(';')
      const qParam = params.map((param) => param.trim()).find((param) => param.startsWith('q='))
      const q = qParam ? Number.parseFloat(qParam.slice(2)) : 1
      return { tag: tag.trim(), q: Number.isNaN(q) ? 0 : q, index }
    })
    .filter((range) => range.tag.length > 0 && range.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index)

  for (const range of ranges) {
    const match = matchSupportedLocale(range.tag)
    if (match) {
      return match
    }
  }
  return null
}

/**
 * Default locale chosen by a design. Throws when the design sets an unsupported value.
 */
export function resolveDesignDefaultLocale(design: { defaultLocale?: unknown }): SupportedLocale {
  const { defaultLocale } = design
  if (defaultLocale === undefined) {
    return BASE_LOCALE
  }
  if (!isSupportedLocale(defaultLocale)) {
    throw new Error(
      `AppDesign.defaultLocale ${JSON.stringify(defaultLocale)} is not supported. ` +
        `Supported locales: ${SUPPORTED_LOCALES.join(', ')}`
    )
  }
  return defaultLocale
}

export function getDefaultLocale(): SupportedLocale {
  return appDefaultLocale
}

/**
 * Set the app's default locale. Called with the value of the main-app design.
 */
export function setDefaultLocale(locale: string): void {
  if (!isSupportedLocale(locale)) {
    throw new Error(
      `Default locale ${JSON.stringify(locale)} is not supported. Supported locales: ${SUPPORTED_LOCALES.join(', ')}`
    )
  }
  appDefaultLocale = locale
}

/**
 * Locale of a request: explicit cookie, then Accept-Language match, then the app's default locale.
 */
export function resolveLocale(request: {
  cookie?: string | null
  acceptLanguage?: string | null
}): SupportedLocale {
  return (
    matchSupportedLocale(request.cookie) ?? matchAcceptLanguage(request.acceptLanguage) ?? getDefaultLocale()
  )
}
