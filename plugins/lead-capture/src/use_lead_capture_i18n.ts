import { useCallback, useEffect, useState } from 'react'
import {
  getActiveLocale,
  subscribeToLocale,
  subscribeToTranslations,
  translatePlugin,
} from '@saas/plugins-core'
import type { LeadCaptureTranslationKey, LeadCaptureTranslationValues } from './translations'

export function useLeadCaptureI18n(): {
  locale: string
  t: (key: LeadCaptureTranslationKey, values?: LeadCaptureTranslationValues) => string
} {
  const [locale, setLocale] = useState<string>(() => getActiveLocale())
  // Render again when catalogs or the app's wording overrides arrive after the first render
  const [, setCatalogRevision] = useState(0)

  useEffect(() => subscribeToLocale((nextLocale: string) => setLocale(nextLocale)), [])
  useEffect(() => subscribeToTranslations(() => setCatalogRevision((revision) => revision + 1)), [])

  const t = useCallback(
    (key: LeadCaptureTranslationKey, values?: LeadCaptureTranslationValues) =>
      translatePlugin('lead-capture', key, { locale, values }),
    [locale]
  )

  return { locale, t }
}
