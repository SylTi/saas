'use client'

import { useState, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { useForm } from 'react-hook-form'
import  Image from 'next/image'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Loader2, Shield, ShieldCheck, ShieldX, Copy, Check } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@saas/ui/button'
import { Input } from '@saas/ui/input'
import { Label } from '@saas/ui/label'
import { Separator } from '@saas/ui/separator'
import { Alert, AlertDescription } from '@saas/ui/alert'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@saas/ui/card'
import { useAuth } from '@/contexts/auth-context'
import { useI18n } from '@/contexts/i18n-context'
import { mfaApi, authApi } from '@/lib/auth'
import { ApiError, logoutEverywhere } from '@/lib/api'
import { getErrorMessage, toastApiError } from '@/lib/api-error'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { mfaCodeSchema, disableMfaSchema, changePasswordSchema, type DisableMfaFormData, type ChangePasswordFormData } from '@/lib/validations'
import type { MfaSetupDTO, MfaStatusDTO } from '@saas/shared'

// The API decides whether the account needs its password
const enableMfaSchema = mfaCodeSchema.extend({ currentPassword: z.string().optional() })

type EnableMfaFormData = z.infer<typeof enableMfaSchema>

export default function SecurityPage(): React.ReactElement {
  const { t } = useI18n('skeleton')
  const router = useRouter()
  const { user, refreshUser, logout } = useAuth()
  const [mfaStatus, setMfaStatus] = useState<MfaStatusDTO | null>(null)
  const [statusFailed, setStatusFailed] = useState(false)
  const [setupData, setSetupData] = useState<MfaSetupDTO | null>(null)
  const [showSetup, setShowSetup] = useState(false)
  const [showDisable, setShowDisable] = useState(false)
  const [copiedCodes, setCopiedCodes] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmLogoutEverywhere, setConfirmLogoutEverywhere] = useState(false)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [passwordLinkSent, setPasswordLinkSent] = useState(false)
  const [passwordNeedsCode, setPasswordNeedsCode] = useState(false)

  const {
    register: registerMfa,
    handleSubmit: handleSubmitMfa,
    reset: resetMfa,
    formState: { errors: mfaErrors, isSubmitting: isSubmittingMfa },
  } = useForm<EnableMfaFormData>({
    resolver: zodResolver(enableMfaSchema),
    mode: 'onBlur',
  })

  const {
    register: registerDisable,
    handleSubmit: handleSubmitDisable,
    reset: resetDisable,
    formState: { errors: disableErrors, isSubmitting: isSubmittingDisable },
  } = useForm<DisableMfaFormData>({
    resolver: zodResolver(disableMfaSchema),
    mode: 'onBlur',
  })

  const {
    register: registerPassword,
    handleSubmit: handleSubmitPassword,
    reset: resetPassword,
    formState: { errors: passwordErrors, isSubmitting: isSubmittingPassword },
  } = useForm<ChangePasswordFormData>({
    resolver: zodResolver(changePasswordSchema),
    mode: 'onBlur',
  })

  const loadMfaStatus = useCallback(async (): Promise<void> => {
    try {
      const status = await mfaApi.status()
      setMfaStatus(status)
    } catch {
      setStatusFailed(true)
    }
  }, [])

  useEffect(() => {
    void loadMfaStatus()
  }, [loadMfaStatus])

  const handleRetryStatus = (): void => {
    setStatusFailed(false)
    void loadMfaStatus()
  }

  const handleStartSetup = async (): Promise<void> => {
    try {
      setError(null)
      const data = await mfaApi.setup()
      setSetupData(data)
      setShowSetup(true)
    } catch (err) {
      setError(getErrorMessage(err, t('security.failedStartMfaSetup')))
    }
  }

  const handleEnableMfa = async (data: EnableMfaFormData): Promise<void> => {
    if (!setupData) return

    try {
      setError(null)
      await mfaApi.enable({
        code: data.code,
        ...(data.currentPassword ? { currentPassword: data.currentPassword } : {}),
      })
      await refreshUser()
      setMfaStatus({ mfaEnabled: true, backupCodesRemaining: setupData.backupCodes.length })
      setShowSetup(false)
      setSetupData(null)
      resetMfa()
      toast.success(t('security.mfaEnabledSuccess'))
    } catch (err) {
      setError(getErrorMessage(err, t('security.failedEnableMfa')))
    }
  }

  const handleDisableMfa = async (data: DisableMfaFormData): Promise<void> => {
    try {
      setError(null)
      await mfaApi.disable(data.code)
      await refreshUser()
      setMfaStatus({ mfaEnabled: false, backupCodesRemaining: 0 })
      setShowDisable(false)
      resetDisable()
      toast.success(t('security.mfaDisabledSuccess'))
    } catch (err) {
      setError(getErrorMessage(err, t('security.failedDisableMfa')))
    }
  }

  const handleChangePassword = async (data: ChangePasswordFormData): Promise<void> => {
    try {
      setPasswordError(null)
      setPasswordLinkSent(false)
      await authApi.changePassword({
        currentPassword: data.currentPassword,
        newPassword: data.newPassword,
        newPasswordConfirmation: data.newPasswordConfirmation,
        ...(data.mfaCode ? { mfaCode: data.mfaCode } : {}),
      })
      setPasswordNeedsCode(false)
      resetPassword()
      toast.success(t('security.passwordChangedSuccess'))
    } catch (err) {
      if (err instanceof ApiError && err.error === 'PasswordNotSet') {
        resetPassword()
        setPasswordLinkSent(true)
        return
      }
      if (err instanceof ApiError && err.error === 'InvalidCode') {
        setPasswordNeedsCode(true)
      }
      setPasswordError(getErrorMessage(err, t('security.failedChangePassword')))
    }
  }

  const copyBackupCodes = async (): Promise<void> => {
    if (!setupData) return

    try {
      await navigator.clipboard.writeText(setupData.backupCodes.join('\n'))
      setCopiedCodes(true)
      setTimeout(() => setCopiedCodes(false), 2000)
      toast.success(t('security.backupCodesCopied'))
    } catch {
      toast.error(t('security.copyFailed'))
    }
  }

  const handleLogoutEverywhere = async (): Promise<void> => {
    try {
      await logoutEverywhere().catch((err: unknown) => {
        // Already signed out, for example from another device
        if (!(err instanceof ApiError && err.statusCode === 401)) throw err
      })
      // The session is gone: this clears what the browser still shows of it
      await logout()
      router.push('/login')
    } catch (err) {
      toastApiError(err, t('security.logoutEverywhereError'))
    }
  }

  if (!user) {
    return <></>
  }

  return (
    <div>
      <h1 className="text-2xl font-bold">{t('security.title')}</h1>
      <p className="text-muted-foreground mt-1">{t('security.subtitle')}</p>

      <Separator className="my-6" />

      {/* Two-Factor Authentication */}
      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Shield className="h-5 w-5" />
            {t('security.twoFactorTitle')}
          </CardTitle>
          <CardDescription>
            {t('security.twoFactorDescription')}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {error && (
            <Alert variant="destructive" className="mb-4">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {statusFailed ? (
            <div className="space-y-4">
              <Alert variant="destructive">
                <AlertDescription>{t('common.unexpectedError')}</AlertDescription>
              </Alert>
              <Button variant="outline" onClick={handleRetryStatus}>
                {t('common.tryAgain')}
              </Button>
            </div>
          ) : !mfaStatus ? (
            <div role="status" aria-label={t('common.loading')}>
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : mfaStatus.mfaEnabled ? (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-green-600">
                <ShieldCheck className="h-5 w-5" />
                <span>{t('security.twoFactorEnabledMessage')}</span>
              </div>
              <p className="text-sm text-muted-foreground">
                {t('security.backupCodesRemaining', { count: mfaStatus.backupCodesRemaining })}
              </p>

              {showDisable ? (
                <form onSubmit={handleSubmitDisable(handleDisableMfa)} className="space-y-4 max-w-sm">
                  <div>
                    <Label htmlFor="disableCode">{t('security.disableCodeLabel')}</Label>
                    <Input
                      id="disableCode"
                      type="text"
                      maxLength={11}
                      placeholder={t('security.mfaCodePlaceholder')}
                      {...registerDisable('code')}
                      className="mt-1"
                    />
                    {disableErrors.code && (
                      <p className="mt-1 text-sm text-destructive">{t(disableErrors.code.message ?? '')}</p>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <Button type="submit" variant="destructive" disabled={isSubmittingDisable}>
                      {isSubmittingDisable ? <Loader2 className="h-4 w-4 animate-spin" /> : t('security.disable')}
                    </Button>
                    <Button type="button" variant="outline" onClick={() => setShowDisable(false)}>
                      {t('security.cancel')}
                    </Button>
                  </div>
                </form>
              ) : (
                <Button variant="outline" onClick={() => setShowDisable(true)}>
                  <ShieldX className="mr-2 h-4 w-4" />
                  {t('security.disable2fa')}
                </Button>
              )}
            </div>
          ) : showSetup && setupData ? (
            <div className="space-y-6">
              <div>
                <h3 className="font-medium mb-2">{t('security.step1Title')}</h3>
                <p className="text-sm text-muted-foreground mb-4">
                  {t('security.step1Description')}
                </p>
                <div className="bg-card p-4 rounded-lg border inline-block">
                  <Image src={setupData.qrCode} alt={t('security.qrCodeAlt')} width={192} height={192} className="w-48 h-48" />
                </div>
              </div>

              <div>
                <h3 className="font-medium mb-2">{t('security.step2Title')}</h3>
                <p className="text-sm text-muted-foreground mb-4">
                  {t('security.step2Description')}
                </p>
                <div className="bg-muted p-4 rounded-lg border">
                  <div className="grid grid-cols-2 gap-2 font-mono text-sm">
                    {setupData.backupCodes.map((code: string, i: number) => (
                      <div key={i}>{code}</div>
                    ))}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void copyBackupCodes()}
                    className="mt-4"
                  >
                    {copiedCodes ? (
                      <>
                        <Check className="mr-2 h-4 w-4" />
                        {t('security.copied')}
                      </>
                    ) : (
                      <>
                        <Copy className="mr-2 h-4 w-4" />
                        {t('security.copyCodes')}
                      </>
                    )}
                  </Button>
                </div>
              </div>

              <form onSubmit={handleSubmitMfa(handleEnableMfa)} className="space-y-4 max-w-sm">
                <div>
                  <Label htmlFor="enableCode">{t('security.step3Label')}</Label>
                  <Input
                    id="enableCode"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength={6}
                    placeholder={t('security.mfaCodePlaceholder')}
                    {...registerMfa('code')}
                    className="mt-1"
                  />
                  {mfaErrors.code && (
                    <p className="mt-1 text-sm text-destructive">{t(mfaErrors.code.message ?? '')}</p>
                  )}
                </div>
                <div>
                  <Label htmlFor="enablePassword">{t('security.currentPassword')}</Label>
                  <Input
                    id="enablePassword"
                    type="password"
                    autoComplete="current-password"
                    aria-describedby="enablePasswordHint"
                    {...registerMfa('currentPassword')}
                    className="mt-1"
                  />
                  <p id="enablePasswordHint" className="mt-1 text-sm text-muted-foreground">
                    {t('security.enablePasswordHint')}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button type="submit" disabled={isSubmittingMfa}>
                    {isSubmittingMfa ? <Loader2 className="h-4 w-4 animate-spin" /> : t('security.enable2fa')}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setShowSetup(false)
                      setSetupData(null)
                      resetMfa()
                    }}
                  >
                    {t('security.cancel')}
                  </Button>
                </div>
              </form>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-amber-600">
                <ShieldX className="h-5 w-5" />
                <span>{t('security.twoFactorDisabledMessage')}</span>
              </div>
              <Button onClick={handleStartSetup}>
                <Shield className="mr-2 h-4 w-4" />
                {t('security.setup2fa')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Change Password */}
      <Card>
        <CardHeader>
          <CardTitle>{t('security.changePasswordTitle')}</CardTitle>
          <CardDescription>
            {t('security.changePasswordDescription')}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {passwordError && (
            <Alert variant="destructive" className="mb-4">
              <AlertDescription>{passwordError}</AlertDescription>
            </Alert>
          )}

          {passwordLinkSent && (
            <Alert className="mb-4">
              <AlertDescription>{t('security.passwordLinkSent')}</AlertDescription>
            </Alert>
          )}

          <form onSubmit={handleSubmitPassword(handleChangePassword)} className="space-y-4 max-w-sm">
            <div>
              <Label htmlFor="currentPassword">{t('security.currentPassword')}</Label>
              <Input
                id="currentPassword"
                type="password"
                {...registerPassword('currentPassword')}
                className="mt-1"
              />
              {passwordErrors.currentPassword && (
                <p className="mt-1 text-sm text-destructive">{t(passwordErrors.currentPassword.message ?? '')}</p>
              )}
            </div>

            <div>
              <Label htmlFor="newPassword">{t('security.newPassword')}</Label>
              <Input
                id="newPassword"
                type="password"
                {...registerPassword('newPassword')}
                className="mt-1"
              />
              {passwordErrors.newPassword && (
                <p className="mt-1 text-sm text-destructive">{t(passwordErrors.newPassword.message ?? '')}</p>
              )}
            </div>

            <div>
              <Label htmlFor="newPasswordConfirmation">{t('security.confirmNewPassword')}</Label>
              <Input
                id="newPasswordConfirmation"
                type="password"
                {...registerPassword('newPasswordConfirmation')}
                className="mt-1"
              />
              {passwordErrors.newPasswordConfirmation && (
                <p className="mt-1 text-sm text-destructive">{t(passwordErrors.newPasswordConfirmation.message ?? '')}</p>
              )}
            </div>

            {passwordNeedsCode && (
              <div>
                <Label htmlFor="passwordMfaCode">{t('security.passwordCodeLabel')}</Label>
                <Input
                  id="passwordMfaCode"
                  type="text"
                  maxLength={11}
                  autoComplete="one-time-code"
                  {...registerPassword('mfaCode')}
                  className="mt-1"
                />
                {passwordErrors.mfaCode && (
                  <p className="mt-1 text-sm text-destructive">{t(passwordErrors.mfaCode.message ?? '')}</p>
                )}
              </div>
            )}

            <Button type="submit" disabled={isSubmittingPassword}>
              {isSubmittingPassword ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {t('security.changing')}
                </>
              ) : (
                t('security.changePassword')
              )}
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* Active Sessions */}
      <Card className="mt-6">
        <CardHeader>
          <CardTitle>{t('security.logoutEverywhereTitle')}</CardTitle>
          <CardDescription>{t('security.logoutEverywhereDescription')}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button variant="outline" onClick={() => setConfirmLogoutEverywhere(true)}>
            {t('security.logoutEverywhere')}
          </Button>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={confirmLogoutEverywhere}
        title={t('security.logoutEverywhereConfirmTitle')}
        description={t('security.logoutEverywhereConfirmDescription')}
        confirmLabel={t('security.logoutEverywhere')}
        onConfirm={() => void handleLogoutEverywhere()}
        onClose={() => setConfirmLogoutEverywhere(false)}
      />
    </div>
  )
}
