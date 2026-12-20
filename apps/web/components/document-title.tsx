'use client'

import { usePathname } from 'next/navigation'
import { useI18n } from '@/contexts/i18n-context'

export function DocumentTitle({ siteTitle }: { siteTitle: string }): React.ReactElement {
  const pathname = usePathname()
  const { t } = useI18n()
  return <title>{pathname === '/login' ? t('auth.login.pageTitle') : siteTitle}</title>
}
