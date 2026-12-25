'use client'

import { Button } from '@saas/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@saas/ui/card'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@saas/ui/alert-dialog'
import type { BillingSubscriptionDTO, SubscriptionDTO } from '@saas/shared'
import { useI18n } from '@/contexts/i18n-context'
import { formatDate } from '@/lib/format'
import { cn } from '@saas/ui/utils'
import { CreditCard, ExternalLink } from 'lucide-react'

export type SubscriptionAction = 'portal' | 'cancel'

interface SubscriptionStatusProps {
  subscription: BillingSubscriptionDTO
  pending: SubscriptionAction | null
  error: string | null
  onAction: (action: SubscriptionAction) => void
}

function endDateLabel({ willRenew, willPause }: SubscriptionDTO): string {
  if (willRenew) return 'billing.renewsOn'
  return willPause ? 'billing.pausesOn' : 'billing.accessUntil'
}

export function SubscriptionStatus({
  subscription,
  pending,
  error,
  onAction,
}: SubscriptionStatusProps): React.ReactElement {
  const { locale, t } = useI18n('skeleton')

  const { subscription: sub, canManage, hasPaymentMethod } = subscription
  const tier = sub?.tier
  const canOpenPortal = canManage && hasPaymentMethod

  const getStatusBadge = (): React.ReactElement | null => {
    if (!sub) return null

    const statusColors: Record<string, string> = {
      active: 'bg-green-100 text-green-800',
      trialing: 'bg-blue-100 text-blue-800',
      past_due: 'bg-yellow-100 text-yellow-800',
      cancelled: 'bg-red-100 text-red-800',
      expired: 'bg-gray-100 text-gray-800',
    }

    return (
      <span className={`px-2 py-1 rounded text-sm font-medium ${statusColors[sub.status] || 'bg-gray-100 text-gray-800'}`}>
        {t(`billing.status.${sub.status}`, undefined, sub.status)}
      </span>
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between">
          {t('billing.subscription')}
          {getStatusBadge()}
        </CardTitle>
        <CardDescription>
          {tier ? t('billing.currentlyOnPlan', { tier: tier.name }) : t('billing.noActiveSubscription')}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {tier && (
          <div className="space-y-4">
            <div>
              <h4 className="font-medium mb-2">{tier.name}</h4>
              {tier.description && (
                <p className="text-sm text-muted-foreground">{tier.description}</p>
              )}
            </div>

            {sub?.expiresAt && (
              <div className="text-sm">
                <span className="text-muted-foreground">
                  {t(endDateLabel(sub))}
                </span>
                {formatDate(sub.expiresAt, locale)}
              </div>
            )}

            {sub?.providerName && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <CreditCard className="h-4 w-4" />
                {t('billing.managedVia', { provider: sub.providerName.charAt(0).toUpperCase() + sub.providerName.slice(1) })}
              </div>
            )}
          </div>
        )}

        {canOpenPortal && (
          <p className={cn('text-sm text-muted-foreground', tier && 'mt-4')}>
            {t('billing.portalHistoryDescription')}
          </p>
        )}

        {error && (
          <div role="alert" className="mt-4 p-3 bg-destructive/10 text-destructive rounded text-sm">
            {error}
          </div>
        )}
      </CardContent>
      <CardFooter className="flex flex-wrap gap-2">
        {canOpenPortal && (
          <Button
            variant="outline"
            onClick={() => onAction('portal')}
            disabled={pending !== null}
          >
            {pending === 'portal' ? (
              t('common.loading')
            ) : (
              <>
                <ExternalLink className="h-4 w-4 mr-2" />
                {t('billing.openPortal')}
              </>
            )}
          </Button>
        )}

        {(sub?.willRenew || sub?.willPause) && canManage && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="destructive" disabled={pending !== null}>
                {pending === 'cancel' ? t('billing.cancelling') : t('billing.cancelSubscription')}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t('billing.cancelSubscriptionTitle')}</AlertDialogTitle>
                <AlertDialogDescription>
                  {sub.expiresAt
                    ? t('billing.cancelSubscriptionUntil', { date: formatDate(sub.expiresAt, locale) })
                    : t('billing.cancelSubscriptionDescription')}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t('billing.keepSubscription')}</AlertDialogCancel>
                <AlertDialogAction onClick={() => onAction('cancel')}>
                  {t('billing.confirmCancel')}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </CardFooter>
    </Card>
  )
}
