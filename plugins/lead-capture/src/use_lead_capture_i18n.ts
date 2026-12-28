import { useCallback, useEffect, useState } from 'react'
import { getActiveLocale, subscribeToLocale, translatePlugin } from '@saas/plugins-core'
import type { LeadCaptureTranslationKey, LeadCaptureTranslationValues } from './translations'

export function useLeadCaptureI18n(): {
  locale: string
  t: (key: LeadCaptureTranslationKey, values?: LeadCaptureTranslationValues) => string
} {
  const [locale, setLocale] = useState<string>(() => getActiveLocale())

  useEffect(() => subscribeToLocale((nextLocale: string) => setLocale(nextLocale)), [])

  const t = useCallback(
    (key: LeadCaptureTranslationKey, values?: LeadCaptureTranslationValues) =>
      translatePlugin('lead-capture', key, { locale, values }),
    [locale]
  )

  return { locale, t }
}
