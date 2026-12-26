'use client'

import { usePathname } from 'next/navigation'
import { useI18n } from '@/contexts/i18n-context'

export function DocumentTitle({
  siteTitle,
  pagesWithOwnTitle = [],
}: {
  siteTitle: string
  /** Paths whose page metadata sets the title: a second title element would compete with it */
  pagesWithOwnTitle?: string[]
}): React.ReactElement | null {
  const pathname = usePathname()
  const { t } = useI18n()
  if (pagesWithOwnTitle.includes(pathname)) {
    return null
  }
  return <title>{pathname === '/login' ? t('auth.login.pageTitle') : siteTitle}</title>
}
