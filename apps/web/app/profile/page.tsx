'use client'

import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@saas/ui/button'
import { Input } from '@saas/ui/input'
import { Label } from '@saas/ui/label'
import { Separator } from '@saas/ui/separator'
import { Alert, AlertDescription } from '@saas/ui/alert'
import { UserAvatar } from '@/components/user-avatar'
import { useAuth } from '@/contexts/auth-context'
import { useI18n } from '@/contexts/i18n-context'
import { authApi } from '@/lib/auth'
import { ApiError } from '@/lib/api'
import { getErrorMessage, toastApiError } from '@/lib/api-error'
import { profileSchema, type ProfileFormData } from '@/lib/validations'

export default function ProfilePage(): React.ReactElement {
  const { t } = useI18n('skeleton')
  const { user, refreshUser } = useAuth()
  const [error, setError] = useState<string | null>(null)
  const [isResending, setIsResending] = useState(false)

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ProfileFormData>({
    resolver: zodResolver(profileSchema),
    mode: 'onBlur',
    defaultValues: {
      fullName: user?.fullName || '',
      avatarUrl: user?.avatarUrl || '',
    },
  })

  const onSubmit = async (data: ProfileFormData): Promise<void> => {
    try {
      setError(null)
      const updated = await authApi.updateProfile({
        fullName: data.fullName ?? '',
        avatarUrl: data.avatarUrl || null,
      })
      await refreshUser()
      if (!data.fullName && updated.fullName) {
        setError(t('profile.nameNotCleared'))
        return
      }
      toast.success(t('profile.updateSuccess'))
    } catch (err) {
      setError(getErrorMessage(err, t('common.unexpectedError')))
    }
  }

  const handleResend = async (): Promise<void> => {
    setIsResending(true)
    try {
      await authApi.resendVerification()
      toast.success(t('profile.verificationSent'))
    } catch (err) {
      if (err instanceof ApiError && err.statusCode === 429) {
        toast.error(t('profile.verificationLimit'))
        return
      }
      toastApiError(err, t('profile.verificationError'))
    } finally {
      setIsResending(false)
    }
  }

  if (!user) {
    return <></>
  }

  return (
    <div>
      <h1 className="text-2xl font-bold">{t('profile.title')}</h1>
      <p className="text-muted-foreground mt-1">{t('profile.subtitle')}</p>

      <Separator className="my-6" />

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-6 max-w-md">
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {/* Avatar Preview */}
        <div className="flex items-center gap-4">
          <UserAvatar user={user} className="h-20 w-20" fallbackClassName="text-2xl" />
          <div>
            <p className="font-medium">{user.fullName || t('profile.noNameSet')}</p>
            <p className="text-sm text-muted-foreground">{user.email}</p>
            {!user.emailVerified && (
              <>
                <p className="text-sm text-amber-600">{t('profile.emailNotVerified')}</p>
                {!user.hasPlaceholderEmail && (
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="h-auto p-0"
                    onClick={handleResend}
                    disabled={isResending}
                  >
                    {t('profile.resendVerification')}
                  </Button>
                )}
              </>
            )}
          </div>
        </div>

        <div>
          <Label htmlFor="fullName">{t('profile.fullName')}</Label>
          <Input
            id="fullName"
            type="text"
            {...register('fullName')}
            className="mt-1"
          />
          {errors.fullName && (
            <p className="mt-1 text-sm text-destructive">{t(errors.fullName.message ?? '')}</p>
          )}
        </div>

        <div>
          <Label htmlFor="email">{t('profile.email')}</Label>
          <Input
            id="email"
            type="email"
            value={user.email}
            disabled
            className="mt-1 bg-muted"
          />
          <p className="mt-1 text-sm text-muted-foreground">
            {t('profile.emailCannotBeChanged')}
          </p>
        </div>

        <div>
          <Label htmlFor="avatarUrl">{t('profile.avatarUrl')}</Label>
          <Input
            id="avatarUrl"
            type="url"
            placeholder={t('profile.avatarUrlPlaceholder')}
            {...register('avatarUrl')}
            className="mt-1"
          />
          {errors.avatarUrl && (
            <p className="mt-1 text-sm text-destructive">{t(errors.avatarUrl.message ?? '')}</p>
          )}
        </div>

        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              {t('profile.saving')}
            </>
          ) : (
            t('profile.saveChanges')
          )}
        </Button>
      </form>
    </div>
  )
}
