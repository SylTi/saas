'use client'

import { useCallback, useEffect, useState } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@saas/ui/card'
import { useI18n } from '@/contexts/i18n-context'
import { billingApi, ApiError } from '@/lib/api'
import type { BalanceDTO } from '@saas/shared'
import { Loader2, Wallet } from 'lucide-react'

interface BalanceCardProps {
  tenantId: number
}

function formatBalance(amount: number, currency: string): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency.toUpperCase(),
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount / 100)
}

export function BalanceCard({ tenantId }: BalanceCardProps): React.ReactElement {
  const { t } = useI18n('skeleton')
  const [balance, setBalance] = useState<BalanceDTO | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchBalance = useCallback(async (): Promise<void> => {
    try {
      setIsLoading(true)
      setError(null)
      const data = await billingApi.getBalance(tenantId)
      setBalance(data)
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message)
      } else {
        setError(t('billing.balanceLoadError'))
      }
    } finally {
      setIsLoading(false)
    }
  }, [tenantId, t])

  useEffect(() => {
    fetchBalance()
  }, [fetchBalance])

  if (isLoading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Wallet className="h-5 w-5" />
            {t('billing.accountBalance')}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-center py-4">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        </CardContent>
      </Card>
    )
  }

  if (error) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Wallet className="h-5 w-5" />
            {t('billing.accountBalance')}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-destructive">{error}</p>
        </CardContent>
      </Card>
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Wallet className="h-5 w-5" />
          {t('billing.accountBalance')}
        </CardTitle>
        <CardDescription>
          {t('billing.availableCreditBalance')}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="text-3xl font-bold text-primary">
          {balance ? formatBalance(balance.balance, balance.currency) : '$0.00'}
        </div>
        <p className="text-sm text-muted-foreground mt-2">
          {t('billing.balanceAppliedToInvoice')}
        </p>
      </CardContent>
    </Card>
  )
}
