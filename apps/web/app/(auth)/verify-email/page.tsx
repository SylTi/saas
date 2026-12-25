'use client'

import { useState, useEffect, useRef, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { Loader2, CheckCircle, XCircle } from 'lucide-react'
import { Button } from '@saas/ui/button'
import { useAuth } from '@/contexts/auth-context'
import { useI18n } from '@/contexts/i18n-context'
import { useHomePath } from '@/contexts/home-path-context'
import { authApi } from '@/lib/auth'
import { ApiError } from '@/lib/api'
import { getErrorMessage } from '@/lib/api-error'
import { pendingVerification } from '@/lib/pending-verification'

const LOGIN_URL = `/login?${new URLSearchParams({ returnTo: '/verify-email' })}`

type VerificationResult = 'verified' | 'refused' | 'failed'

function VerifyEmailContent(): React.ReactElement {
  const { t } = useI18n('skeleton')
  const router = useRouter()
  const searchParams = useSearchParams()
  const { user, isLoading, logout, refreshUser } = useAuth()
  const homePath = useHomePath()
  // Back from the login page, the token is no longer in the URL
  const [token] = useState(() => searchParams.get('token') || pendingVerification.read())
  const [result, setResult] = useState<VerificationResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const hasStarted = useRef(false)

  const userId = user?.id
  const isVerified = result === 'verified'

  useEffect(() => {
    if (!token || isLoading || isVerified) {
      return
    }

    // The link only works in a session of the account being verified
    if (!userId) {
      pendingVerification.store(token)
      router.replace(LOGIN_URL)
      return
    }

    // The token works once
    if (hasStarted.current) {
      return
    }
    hasStarted.current = true

    const verifyEmail = async (): Promise<void> => {
      try {
        await authApi.verifyEmail(token)
        pendingVerification.clear()
        setResult('verified')
        await refreshUser()
      } catch (err) {
        if (err instanceof ApiError && err.statusCode === 401) {
          // The session has ended: once the user is cleared, this page asks to sign in
          await refreshUser()
        } else {
          pendingVerification.clear()
        }
        if (err instanceof ApiError && err.error === 'InvalidToken') {
          setResult('refused')
          return
        }
        setResult('failed')
        setError(getErrorMessage(err, t('common.unexpectedError')))
      }
    }

    verifyEmail()
  }, [token, isLoading, isVerified, userId, router, refreshUser, t])

  const handleSignOut = async (): Promise<void> => {
    try {
      // Without a user, the effect above asks to sign in and keeps the token
      await logout()
    } catch {
      setError(t('common.unexpectedError'))
    }
  }

  if (isVerified) {
    return (
      <div className="text-center">
        <CheckCircle className="mx-auto h-12 w-12 text-primary" />
        <h2 className="mt-4 text-2xl font-bold tracking-tight text-foreground">{t('auth.verify.successTitle')}</h2>
        <p className="mt-2 text-muted-foreground">
          {t('auth.verify.successMessage')}
        </p>
        <Link href={homePath}>
          <Button className="mt-6">{t('common.goToDashboard')}</Button>
        </Link>
      </div>
    )
  }

  if (!token && !isLoading) {
    return (
      <div className="text-center">
        <XCircle className="mx-auto h-12 w-12 text-destructive" />
        <h2 className="mt-4 text-2xl font-bold tracking-tight text-foreground">{t('auth.verify.invalidLinkTitle')}</h2>
        <p className="mt-2 text-muted-foreground">
          {t('auth.verify.invalidLinkMessage')}
        </p>
        <Link href="/login">
          <Button className="mt-6">{t('common.goToLogin')}</Button>
        </Link>
      </div>
    )
  }

  if (user && result) {
    return (
      <div className="text-center">
        <XCircle className="mx-auto h-12 w-12 text-destructive" />
        <h2 className="mt-4 text-2xl font-bold tracking-tight text-foreground">
          {t('auth.verify.failedTitle')}
        </h2>
        {result === 'refused' && (
          <>
            <p className="mt-2 text-muted-foreground">
              {t('auth.verify.refusedMessage', { email: user.email })}
            </p>
            <p className="mt-2 text-muted-foreground">{t('auth.verify.switchAccountHint')}</p>
          </>
        )}
        {error && (
          <p role="alert" className="mt-2 text-muted-foreground">
            {error}
          </p>
        )}
        <div className="mt-6 space-x-4">
          {result === 'refused' && <Button onClick={handleSignOut}>{t('auth.verify.signOut')}</Button>}
          <Link href={homePath}>
            <Button variant="outline">{t('common.goToDashboard')}</Button>
          </Link>
        </div>
      </div>
    )
  }

  return (
    <div className="text-center">
      <Loader2 className="mx-auto h-12 w-12 animate-spin text-primary" />
      <h2 className="mt-4 text-2xl font-bold tracking-tight text-foreground">
        {t('auth.verify.verifyingTitle')}
      </h2>
      <p className="mt-2 text-muted-foreground">{t('auth.verify.verifyingMessage')}</p>
    </div>
  )
}

export default function VerifyEmailPage(): React.ReactElement {
  const { t } = useI18n('skeleton')

  return (
    <Suspense
      fallback={
        <div className="text-center">
          <Loader2 className="mx-auto h-12 w-12 animate-spin text-primary" />
          <p className="mt-4 text-muted-foreground">{t('auth.verify.loading')}</p>
        </div>
      }
    >
      <VerifyEmailContent />
    </Suspense>
  )
}
