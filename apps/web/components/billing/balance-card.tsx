'use client'

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@saas/ui/card'
import { useI18n } from '@/contexts/i18n-context'
import { LoadError } from '@/components/load-error'
import { billingApi } from '@/lib/api'
import { getErrorMessage } from '@/lib/api-error'
import { formatMoney } from '@/lib/format'
import { useLoad } from '@/lib/use-load'
import { Loader2, Wallet } from 'lucide-react'

interface BalanceCardProps {
  tenantId: number
}

export function BalanceCard({ tenantId }: BalanceCardProps): React.ReactElement {
  const { locale, t } = useI18n('skeleton')
  const { data: balance, error, reload } = useLoad(tenantId, () => billingApi.getBalance(tenantId))

  let content: React.ReactElement
  if (error !== null) {
    content = (
      <LoadError message={getErrorMessage(error, t('billing.balanceLoadError'))} onRetry={reload} />
    )
  } else if (!balance) {
    content = (
      <div className="flex items-center justify-center py-4">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    )
  } else {
    content = (
      <>
        <div className="text-3xl font-bold text-primary">
          {formatMoney(balance.balance, balance.currency, locale)}
        </div>
        <p className="text-sm text-muted-foreground mt-2">
          {t('billing.balanceAppliedToInvoice')}
        </p>
      </>
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Wallet className="h-5 w-5" />
          {t('billing.accountBalance')}
        </CardTitle>
        {balance && (
          <CardDescription>
            {t('billing.availableCreditBalance')}
          </CardDescription>
        )}
      </CardHeader>
      <CardContent>{content}</CardContent>
    </Card>
  )
}
