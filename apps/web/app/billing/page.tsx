'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useAuth } from '@/contexts/auth-context'
import { useI18n } from '@/contexts/i18n-context'
import { ApiError, billingApi } from '@/lib/api'
import { getErrorMessage, toastApiError } from '@/lib/api-error'
import { formatMoney } from '@/lib/format'
import { useLoad } from '@/lib/use-load'
import { LoadError } from '@/components/load-error'
import { PricingCard } from '@/components/billing/pricing-card'
import { SubscriptionStatus, type SubscriptionAction } from '@/components/billing/subscription-status'
import { BalanceCard } from '@/components/billing/balance-card'
import { CouponRedemption } from '@/components/billing/coupon-redemption'
import { Tabs, TabsList, TabsTrigger } from '@saas/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@saas/ui/select'
import { Button } from '@saas/ui/button'
import { Input } from '@saas/ui/input'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@saas/ui/card'
import type { UserDTO, ValidateDiscountCodeResponse } from '@saas/shared'
import { Tag, X, CheckCircle } from 'lucide-react'
import { toast } from 'sonner'

type SubscriptionRequest =
  | { status: 'pending'; action: SubscriptionAction }
  | { status: 'failed'; message: string }
  | { status: 'redirect'; url: string }

export default function BillingPage(): React.ReactElement {
  const { user, isLoading } = useAuth()
  return (
    <BillingContent
      key={`${user?.id}:${user?.currentTenantId}`}
      user={user}
      authLoading={isLoading}
    />
  )
}

function BillingContent({ user, authLoading }: {
  user: UserDTO | null
  authLoading: boolean
}): React.ReactElement {
  const { locale, t } = useI18n('skeleton')
  const tenantId = user?.currentTenantId
  const tiersLoad = useLoad(authLoading ? null : 'tiers', () => billingApi.getTiers())
  // Each refresh of the account checks again what it may do here, without hiding the page
  const subscriptionLoad = useLoad(authLoading || !tenantId ? null : user, () =>
    billingApi.getSubscription(tenantId!)
  )
  const tiers = tiersLoad.data ?? []
  const subscription = subscriptionLoad.data
  const [request, setRequest] = useState<SubscriptionRequest | null>(null)
  const [checkoutLoading, setCheckoutLoading] = useState(false)
  const [checkoutError, setCheckoutError] = useState<{ message: string; hasSubscription: boolean } | null>(null)
  const [selectedInterval, setSelectedInterval] = useState<'month' | 'year'>('month')
  const [selectedCurrency, setSelectedCurrency] = useState<string>('usd')
  const [balanceKey, setBalanceKey] = useState(0)

  // Discount code state
  const [discountCode, setDiscountCode] = useState('')
  const [discountValidation, setDiscountValidation] = useState<ValidateDiscountCodeResponse | null>(null)
  const [validatingDiscount, setValidatingDiscount] = useState(false)
  const [selectedPriceId, setSelectedPriceId] = useState<number | null>(null)

  // Only the account and tenant that requested the portal can open it.
  useEffect(() => {
    if (request?.status === 'redirect') window.location.assign(request.url)
  }, [request])

  const handleSubscriptionAction = async (action: SubscriptionAction): Promise<void> => {
    if (!tenantId) return
    setRequest({ status: 'pending', action })
    try {
      if (action === 'portal') {
        const { url } = await billingApi.createPortal({ tenantId, returnUrl: window.location.href })
        setRequest({ status: 'redirect', url })
      } else {
        await billingApi.cancelSubscription(tenantId)
        setRequest(null)
        toast.success(t('billing.cancellationConfirmed'))
        void subscriptionLoad.reload()
      }
    } catch (err) {
      const fallback = action === 'portal' ? 'billing.portalOpenError' : 'billing.cancelSubscriptionError'
      setRequest({ status: 'failed', message: err instanceof Error ? err.message : t(fallback) })
    }
  }

  const handleValidateDiscountCode = async (priceId: number): Promise<void> => {
    if (!discountCode.trim()) {
      setDiscountValidation(null)
      return
    }

    try {
      setValidatingDiscount(true)
      setSelectedPriceId(priceId)
      const result = await billingApi.validateDiscountCode(discountCode.trim().toUpperCase(), priceId, tenantId ?? undefined)
      setDiscountValidation(result)
      if (!result.valid) {
        toast.error(result.message ?? t('billing.invalidDiscountCode'))
      }
    } catch (err) {
      toastApiError(err, t('billing.discountValidationError'))
      setDiscountValidation(null)
    } finally {
      setValidatingDiscount(false)
    }
  }

  const clearDiscountCode = (): void => {
    setDiscountCode('')
    setDiscountValidation(null)
    setSelectedPriceId(null)
  }

  const handleSubscribe = async (priceId: string): Promise<void> => {
    setCheckoutLoading(true)
    setCheckoutError(null)
    try {
      const payload: Parameters<typeof billingApi.createCheckout>[0] = {
        priceId,
        tenantId: tenantId ?? undefined,
        successUrl: `${window.location.origin}/billing/success`,
        cancelUrl: `${window.location.origin}/billing`,
      }

      // Include discount code if validated
      if (discountValidation?.valid && discountCode.trim()) {
        payload.discountCode = discountCode.trim().toUpperCase()
      }

      const { url } = await billingApi.createCheckout(payload)
      window.location.assign(url)
    } catch (err) {
      setCheckoutError({
        message: getErrorMessage(err, t('billing.checkoutError')),
        hasSubscription: err instanceof ApiError && err.error === 'SubscriptionConflict',
      })
      setCheckoutLoading(false)
    }
  }

  const handleBalanceRefresh = (): void => {
    setBalanceKey((prev) => prev + 1)
  }

  const activePrices = tiers.flatMap((tier) => tier.prices.filter((price) => price.isActive))
  const availableCurrencies = Array.from(new Set(activePrices.map((price) => price.currency)))
  const currency = availableCurrencies.includes(selectedCurrency)
    ? selectedCurrency
    : (availableCurrencies[0] ?? selectedCurrency)
  const discountCurrency =
    activePrices.find((price) => price.id === selectedPriceId)?.currency ?? currency
  const yearlySaving = Math.max(
    0,
    ...tiers
      .filter((tier) => tier.prices.some((price) => price.isActive && price.interval === 'year'))
      .map((tier) => tier.tier.yearlyDiscountPercent ?? 0)
  )

  if (authLoading || tiersLoad.isLoading || subscriptionLoad.isLoading) {
    return (
      <div className="container mx-auto py-8">
        <div className="animate-pulse space-y-4">
          <div className="h-8 bg-gray-200 rounded w-1/4"></div>
          <div className="h-4 bg-gray-200 rounded w-1/2"></div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mt-8">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-96 bg-gray-200 rounded"></div>
            ))}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="container mx-auto py-8">
      <div className="mb-8">
        <h1 className="text-3xl font-bold">{t('billing.title')}</h1>
        <p className="text-muted-foreground">
          {t('billing.subtitle')}
        </p>
      </div>

      {checkoutError && (
        <div role="alert" className="mb-6 p-4 bg-destructive/10 text-destructive rounded">
          <p>{checkoutError.message}</p>
          {checkoutError.hasSubscription && subscription?.canManage && (
            <Button
              variant="outline"
              className="mt-3"
              onClick={() => void handleSubscriptionAction('portal')}
              disabled={request?.status === 'pending'}
            >
              {t('billing.openPortal')}
            </Button>
          )}
        </div>
      )}

      {tenantId && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-8">
          <BalanceCard key={balanceKey} tenantId={tenantId} />
          <CouponRedemption teamId={tenantId} onRedeemed={handleBalanceRefresh} />
        </div>
      )}

      {subscriptionLoad.error !== null && (
        <Card className="mb-8">
          <LoadError
            message={getErrorMessage(subscriptionLoad.error, t('billing.subscriptionLoadError'))}
            onRetry={subscriptionLoad.reload}
          />
        </Card>
      )}

      {tenantId && subscription && (
        <div className="mb-8">
          <SubscriptionStatus
            subscription={subscription}
            pending={request?.status === 'pending' ? request.action : null}
            error={request?.status === 'failed' ? request.message : null}
            onAction={handleSubscriptionAction}
          />
        </div>
      )}

      <div className="mb-6">
        <h2 className="text-2xl font-semibold mb-4">{t('billing.availablePlans')}</h2>

        <div className="flex flex-wrap items-center gap-4 mb-6">
          <Tabs
            value={selectedInterval}
            onValueChange={(v) => setSelectedInterval(v as 'month' | 'year')}
          >
            <TabsList>
              <TabsTrigger value="month">{t('billing.monthly')}</TabsTrigger>
              <TabsTrigger value="year">
                {t('billing.yearly')}
                {yearlySaving > 0 && (
                  <span className="ml-1 text-xs text-green-600">
                    {t('billing.saveUpTo', { percent: yearlySaving })}
                  </span>
                )}
              </TabsTrigger>
            </TabsList>
          </Tabs>

          {availableCurrencies.length > 1 && (
            <Select value={currency} onValueChange={setSelectedCurrency}>
              <SelectTrigger className="w-[100px]" aria-label={t('billing.currency')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {availableCurrencies.map((option) => (
                  <SelectItem key={option} value={option}>
                    {option.toUpperCase()}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>

        {/* Discount Code Input */}
        {user && (
          <Card className="mb-6">
            <CardHeader className="pb-3">
              <CardTitle className="text-lg flex items-center gap-2">
                <Tag className="h-5 w-5" />
                {t('billing.discountCode')}
              </CardTitle>
              <CardDescription>
                {t('billing.discountCodeDescription')}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Input
                    aria-label={t('billing.discountCode')}
                    placeholder={t('billing.enterDiscountCode')}
                    value={discountCode}
                    onChange={(e) => {
                      setDiscountCode(e.target.value.toUpperCase())
                      if (discountValidation) {
                        setDiscountValidation(null)
                      }
                    }}
                    disabled={validatingDiscount}
                    className="font-mono uppercase pr-8"
                  />
                  {discountCode && (
                    <button
                      type="button"
                      aria-label={t('billing.clearDiscountCode')}
                      onClick={clearDiscountCode}
                      disabled={validatingDiscount}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>

              {discountValidation?.valid && (
                <div className="mt-3 p-3 bg-green-50 border border-green-200 rounded-lg">
                  <div className="flex items-center gap-2 text-green-700">
                    <CheckCircle className="h-4 w-4" />
                    <span className="font-medium">{t('billing.discountApplied')}</span>
                  </div>
                  <div className="mt-1 text-sm text-green-600">
                    <p>{t('billing.original')}: {formatMoney(discountValidation.originalAmount, discountCurrency, locale)}</p>
                    <p>{t('billing.discount')}: -{formatMoney(discountValidation.discountApplied, discountCurrency, locale)}</p>
                    <p className="font-semibold">
                      {t('billing.newPrice')}: {formatMoney(discountValidation.discountedAmount, discountCurrency, locale)}
                    </p>
                  </div>
                </div>
              )}

              {discountCode && !discountValidation && !validatingDiscount && (
                <p className="mt-2 text-sm text-muted-foreground">
                  {t('billing.clickPlanToValidate')}
                </p>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      {tiersLoad.error !== null ? (
        <LoadError
          message={getErrorMessage(tiersLoad.error, t('billing.loadError'))}
          onRetry={tiersLoad.reload}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {[...tiers]
            .sort((a, b) => a.tier.level - b.tier.level)
            .map((billingTier) => {
              const matchingPrice = billingTier.prices.find(
                (p) => p.interval === selectedInterval && p.currency === currency && p.isActive
              )
              const priceId = matchingPrice?.id
              const priceDiscount =
                discountValidation?.valid && selectedPriceId === priceId
                  ? discountValidation
                  : undefined

              return (
                <PricingCard
                  key={billingTier.tier.id}
                  billingTier={billingTier}
                  currentTierSlug={subscription?.subscription?.tier?.slug}
                  selectedInterval={selectedInterval}
                  selectedCurrency={currency}
                  onSubscribe={(id) => {
                    // An entered code must be valid for this price; the next click then subscribes
                    if (discountCode.trim() && priceId && !priceDiscount) {
                      void handleValidateDiscountCode(priceId)
                    } else {
                      void handleSubscribe(id)
                    }
                  }}
                  isLoading={checkoutLoading || (validatingDiscount && selectedPriceId === priceId)}
                  discountValidation={priceDiscount}
                  // Visitors without a workspace never had a trial; a workspace's history loads first
                  trialAvailable={subscription?.trialAvailable ?? !tenantId}
                />
              )
            })}
        </div>
      )}

      {!user && (
        <div className="mt-8 p-4 bg-muted rounded text-center">
          <p className="text-muted-foreground">
            {t('billing.pleaseSignInPrefix')} <Link href="/login" className="text-primary underline">{t('billing.signIn')}</Link> {t('billing.pleaseSignInSuffix')}
          </p>
        </div>
      )}
    </div>
  )
}
