import { useCallback, useEffect, useState } from 'react'
import {
  getActiveLocale,
  subscribeToLocale,
  subscribeToTranslations,
  translatePlugin,
} from '@saas/plugins-core'
import type { McpTranslationKey, McpTranslationValues } from './translations'

export function useMcpI18n(): {
  locale: string
  t: (key: McpTranslationKey, values?: McpTranslationValues) => string
} {
  const [locale, setLocale] = useState<string>(() => getActiveLocale())
  // Render again when catalogs arrive after the first render, such as the app's scope labels
  const [, setCatalogRevision] = useState(0)

  useEffect(() => subscribeToLocale((nextLocale: string) => setLocale(nextLocale)), [])
  useEffect(() => subscribeToTranslations(() => setCatalogRevision((revision) => revision + 1)), [])

  const t = useCallback(
    (key: McpTranslationKey, values?: McpTranslationValues) =>
      translatePlugin('mcp', key, { locale, values }),
    [locale]
  )

  return { locale, t }
}
