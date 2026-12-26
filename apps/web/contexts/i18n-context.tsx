'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  registerPluginTranslations,
  setActiveLocale,
  subscribeToLocale,
  translatePlugin,
  type PluginTranslations,
} from '@saas/plugins-core'
import { clientPluginLoaders } from '@saas/config/plugins/client'
import { registerSkeletonTranslations } from '@/lib/i18n/skeleton-catalog'
import { DEFAULT_LOCALE, LOCALE_COOKIE_NAME } from '@/lib/i18n/constants'
const registeredNamespaces = new Set<string>()

function normalizeLocale(locale: string | null | undefined): string {
  const normalized = (locale ?? '').trim().toLowerCase()
  return normalized.length > 0 ? normalized : DEFAULT_LOCALE
}

function readLocaleCookie(): string | null {
  if (typeof document === 'undefined') {
    return null
  }

  const match = document.cookie.match(
    new RegExp(`(?:^|; )${LOCALE_COOKIE_NAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}=([^;]+)`)
  )
  return match ? decodeURIComponent(match[1]) : null
}

function writeLocaleCookie(locale: string): void {
  if (typeof document === 'undefined') {
    return
  }
  document.cookie = `${LOCALE_COOKIE_NAME}=${encodeURIComponent(locale)};path=/;max-age=31536000;SameSite=Lax`
}

function detectNavigatorLocale(): string {
  if (typeof navigator === 'undefined') {
    return DEFAULT_LOCALE
  }
  return normalizeLocale(navigator.language)
}

function ensureRegisteredNamespace(namespace: string, translations: PluginTranslations): void {
  if (registeredNamespaces.has(namespace)) {
    return
  }
  registerPluginTranslations(namespace, translations)
  registeredNamespaces.add(namespace)
}

interface I18nContextValue {
  locale: string
  setLocale: (locale: string) => void
  /** Changes once plugin translations have been registered */
  catalogRevision: number
}

const I18nContext = createContext<I18nContextValue | undefined>(undefined)

interface I18nProviderProps {
  children: ReactNode
  initialLocale?: string
  /** Main-app design overrides of the skeleton catalog, resolved on the server. */
  skeletonTranslations?: PluginTranslations
}

export function I18nProvider({
  children,
  initialLocale,
  skeletonTranslations,
}: I18nProviderProps): React.ReactElement {
  // Built-in strings are needed during server rendering and the first client render.
  useState(() => registerSkeletonTranslations(skeletonTranslations))
  const [locale, setLocaleState] = useState<string>(() => normalizeLocale(initialLocale ?? DEFAULT_LOCALE))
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

  // True while the saved (or browser) locale is adopted, which is not a choice to save
  const adoptingLocale = useRef(false)

  // Every locale change, the host's setLocale or a plugin's setActiveLocale, is saved here
  useEffect(() => {
    const unsubscribe = subscribeToLocale((nextLocale) => {
      setLocaleState(nextLocale)
      if (!adoptingLocale.current) {
        writeLocaleCookie(nextLocale)
      }
      if (typeof document !== 'undefined') {
        document.documentElement.lang = nextLocale
      }
    })
    return unsubscribe
  }, [])

  useEffect(() => {
    const persisted = readLocaleCookie()
    const detected = persisted ?? detectNavigatorLocale()
    const resolved = normalizeLocale(detected)
    adoptingLocale.current = true
    setActiveLocale(resolved)
    adoptingLocale.current = false
    if (typeof document !== 'undefined') {
      document.documentElement.lang = resolved
    }
  }, [])

  const setLocale = useCallback((nextLocale: string) => {
    setActiveLocale(normalizeLocale(nextLocale))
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
