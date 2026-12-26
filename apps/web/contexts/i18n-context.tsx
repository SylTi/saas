'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import {
  getDefaultLocale,
  matchSupportedLocale,
  registerPluginTranslations,
  setActiveLocale,
  setDefaultLocale,
  subscribeToLocale,
  translatePlugin,
  type PluginTranslations,
  type SupportedLocale,
} from '@saas/plugins-core'
import { clientPluginLoaders } from '@saas/config/plugins/client'
import { SKELETON_TRANSLATIONS } from '@/lib/i18n/skeleton-translations'
import { LOCALE_COOKIE_NAME } from '@/lib/i18n/constants'
const registeredNamespaces = new Set<string>()

function normalizeLocale(locale: string | null | undefined): SupportedLocale {
  return matchSupportedLocale(locale) ?? getDefaultLocale()
}

function writeLocaleCookie(locale: string): void {
  if (typeof document === 'undefined') {
    return
  }
  document.cookie = `${LOCALE_COOKIE_NAME}=${encodeURIComponent(locale)};path=/;max-age=31536000;SameSite=Lax`
}

function ensureRegisteredNamespace(namespace: string, translations: PluginTranslations): void {
  if (registeredNamespaces.has(namespace)) {
    return
  }
  registerPluginTranslations(namespace, translations)
  registeredNamespaces.add(namespace)
}

// Built-in strings are needed during server rendering and the first client render.
ensureRegisteredNamespace('skeleton', SKELETON_TRANSLATIONS)

interface I18nContextValue {
  locale: string
  setLocale: (locale: string) => void
  /** Changes once plugin translations have been registered */
  catalogRevision: number
}

const I18nContext = createContext<I18nContextValue | undefined>(undefined)

interface I18nProviderProps {
  children: ReactNode
  /** Locale the server resolved for this request (cookie, Accept-Language, app default). */
  initialLocale?: string
  /** App default locale from the main-app design, applied before the first render. */
  defaultLocale?: SupportedLocale
}

export function I18nProvider({ children, initialLocale, defaultLocale }: I18nProviderProps): React.ReactElement {
  // The server already resolved the locale: adopt it so that hydration renders the same language.
  const [locale, setLocaleState] = useState<string>(() => {
    if (defaultLocale) {
      setDefaultLocale(defaultLocale)
    }
    return normalizeLocale(initialLocale)
  })
  const [catalogRevision, setCatalogRevision] = useState(0)

  useEffect(() => {
    let cancelled = false

    const registerPluginNamespaces = async (): Promise<void> => {
      await Promise.all(
        Object.entries(clientPluginLoaders).map(async ([pluginId, loader]) => {
          try {
            const pluginModule = await loader()
            const pluginTranslations = (pluginModule as { translations?: unknown }).translations
            if (
              cancelled ||
              !pluginTranslations ||
              typeof pluginTranslations !== 'object'
            ) {
              return
            }

            ensureRegisteredNamespace(pluginId, pluginTranslations as PluginTranslations)
          } catch {
            // Plugin translation registration is best effort.
          }
        })
      )
      if (!cancelled) {
        setCatalogRevision((revision) => revision + 1)
      }
    }

    void registerPluginNamespaces()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const unsubscribe = subscribeToLocale((nextLocale) => {
      setLocaleState(nextLocale)
      if (typeof document !== 'undefined') {
        document.documentElement.lang = nextLocale
      }
    })
    return unsubscribe
  }, [])

  useEffect(() => {
    setActiveLocale(normalizeLocale(initialLocale))
  }, [initialLocale])

  const setLocale = useCallback((nextLocale: string) => {
    const normalized = normalizeLocale(nextLocale)
    setActiveLocale(normalized)
    writeLocaleCookie(normalized)
    if (typeof document !== 'undefined') {
      document.documentElement.lang = normalized
    }
  }, [])

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      catalogRevision,
    }),
    [locale, setLocale, catalogRevision]
  )

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useLocale(): I18nContextValue {
  const context = useContext(I18nContext)
  if (!context) {
    throw new Error('useLocale must be used within I18nProvider')
  }
  return context
}

export function useI18n(namespace: string = 'skeleton'): {
  locale: string
  t: (key: string, values?: Record<string, string | number>, defaultValue?: string) => string
} {
  const { locale } = useLocale()

  const t = useCallback(
    (key: string, values?: Record<string, string | number>, defaultValue?: string) =>
      translatePlugin(namespace, key, {
        locale,
        values,
        defaultValue,
      }),
    [locale, namespace]
  )

  return { locale, t }
}
