import { useCallback, useEffect, useState } from 'react'
import { getActiveLocale, subscribeToLocale, translatePlugin } from '@saas/plugins-core'
import type { NotesTranslationKey, NotesTranslationValues } from './translations'

export function useNotesI18n(): {
  locale: string
  t: (key: NotesTranslationKey, values?: NotesTranslationValues) => string
} {
  const [locale, setLocale] = useState<string>(() => getActiveLocale())

  useEffect(() => {
    const unsubscribe = subscribeToLocale((nextLocale: string) => {
      setLocale(nextLocale)
    })
    return unsubscribe
  }, [])

  const t = useCallback(
    (key: NotesTranslationKey, values?: NotesTranslationValues) =>
      translatePlugin('notes', key, {
        locale,
        values,
      }),
    [locale]
  )

  return { locale, t }
}
