'use client'

import { useEffect, useState, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Loader2 } from 'lucide-react'
import { Alert, AlertDescription } from '@saas/ui/alert'
import { Button } from '@saas/ui/button'
import { useAuth } from '@/contexts/auth-context'
import { useI18n } from '@/contexts/i18n-context'
import { useHomePath } from '@/contexts/home-path-context'
import { getSafeRedirectPath } from '@/lib/safe-redirect'

interface CallbackErrorProps {
  title: string
  message: string
  actionLabel: string
  onAction: () => void
}

function CallbackError({
  title,
  message,
  actionLabel,
  onAction,
}: CallbackErrorProps): React.ReactElement {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 py-12 px-4">
      <div className="max-w-md w-full space-y-8 text-center">
        <h2 className="text-2xl font-bold text-gray-900">{title}</h2>
        <Alert variant="destructive">
          <AlertDescription>{message}</AlertDescription>
        </Alert>
        <Button onClick={onAction}>{actionLabel}</Button>
      </div>
    </div>
  )
}

/** Shown when the API refused to link an account because the sign-in is not recent */
function RecentSignInRequired(): React.ReactElement {
  const { t } = useI18n('skeleton')
  const router = useRouter()
  const { logout } = useAuth()
  const [hasFailed, setHasFailed] = useState(false)

  const handleSignInAgain = async (): Promise<void> => {
    try {
      setHasFailed(false)
      // The login page sends a signed-in user away
      await logout()
      router.push(`/login?${new URLSearchParams({ returnTo: '/profile/settings' })}`)
    } catch {
      setHasFailed(true)
    }
  }

  return (
    <CallbackError
      title={t('auth.oauth.recentSignInTitle')}
      message={t(hasFailed ? 'common.unexpectedError' : 'auth.oauth.recentSignInRequired')}
      actionLabel={t('auth.oauth.signInAgain')}
      onAction={() => void handleSignInAgain()}
    />
  )
}

function OAuthCallbackContent(): React.ReactElement {
  const { t } = useI18n('skeleton')
  const router = useRouter()
  const searchParams = useSearchParams()
  const { refreshUser } = useAuth()
  const homePath = useHomePath()
  const [hasRefreshFailed, setHasRefreshFailed] = useState(false)

  const success = searchParams.get('success')
  // The query string can be written by anyone, so the error itself is never displayed
  const hasError = searchParams.has('error')
  const isNewUser = searchParams.get('isNewUser') === 'true'
  const callbackUrl = searchParams.get('callbackUrl')

  // Determine redirect URL - use callbackUrl if provided, otherwise default
  const redirectUrl = getSafeRedirectPath(callbackUrl, isNewUser ? '/profile' : homePath)
  const loginUrl = callbackUrl ? `/login?${new URLSearchParams({ returnTo: redirectUrl })}` : '/login'

  useEffect(() => {
    if (success === 'true') {
      // Refresh user data and redirect to callback URL
      refreshUser()
        .then((user) => {
          if (!user) {
            setHasRefreshFailed(true)
            return
          }
          router.push(redirectUrl)
        })
        .catch((err) => {
          console.error('[OAuthCallback] Failed to refresh user:', err)
          setHasRefreshFailed(true)
        })
    }
  }, [success, redirectUrl, router, refreshUser])

  if (searchParams.get('error') === 'recent_sign_in_required') {
    return <RecentSignInRequired />
  }

  // Show error from URL params, refresh failure, or invalid callback status
  const invalidCallback = success !== 'true' && !hasError
  const displayError =
    hasError || hasRefreshFailed
      ? t('auth.oauth.refreshError')
      : invalidCallback
        ? t('auth.oauth.invalidCallback')
        : null
  if (displayError) {
    return (
      <CallbackError
        title={t('auth.oauth.failedTitle')}
        message={displayError}
        actionLabel={t('auth.oauth.backToLogin')}
        onAction={() => router.push(loginUrl)}
      />
    )
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50">
      <div className="text-center">
        <Loader2 className="h-8 w-8 animate-spin mx-auto text-blue-600" />
        <p className="mt-4 text-gray-600">{t('auth.oauth.completing')}</p>
      </div>
    </div>
  )
}

export default function OAuthCallbackPage(): React.ReactElement {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-gray-50">
          <Loader2 className="h-8 w-8 animate-spin text-blue-600" />
        </div>
      }
    >
      <OAuthCallbackContent />
    </Suspense>
  )
}
