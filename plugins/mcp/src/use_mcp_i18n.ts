import { useCallback, useEffect, useState } from 'react'
import { getActiveLocale, subscribeToLocale, translatePlugin } from '@saas/plugins-core'
import type { McpTranslationKey, McpTranslationValues } from './translations'

export function useMcpI18n(): {
  locale: string
  t: (key: McpTranslationKey, values?: McpTranslationValues) => string
} {
  const [locale, setLocale] = useState<string>(() => getActiveLocale())

  useEffect(() => subscribeToLocale((nextLocale: string) => setLocale(nextLocale)), [])

  const t = useCallback(
    (key: McpTranslationKey, values?: McpTranslationValues) =>
      translatePlugin('mcp', key, { locale, values }),
    [locale]
  )

  return { locale, t }
}
