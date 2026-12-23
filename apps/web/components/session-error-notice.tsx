'use client'

import { useEffect } from 'react'
import { toast } from 'sonner'
import { useAuth } from '@/contexts/auth-context'
import { useI18n } from '@/contexts/i18n-context'

const TOAST_ID = 'session-error'

/**
 * Tells a signed-in user that the session could not be checked. They stay signed in.
 */
export function SessionErrorNotice(): null {
  const { sessionError, hasUserInfoCookie } = useAuth()
  const { t } = useI18n('skeleton')
  const showNotice = sessionError !== null && hasUserInfoCookie

  useEffect(() => {
    if (!showNotice) {
      return
    }
    toast.error(t('auth.session.unavailable'), { id: TOAST_ID, duration: Infinity })
    return () => {
      toast.dismiss(TOAST_ID)
    }
  }, [showNotice, t])

  return null
}
