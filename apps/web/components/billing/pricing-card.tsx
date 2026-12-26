'use client'

import { Button } from '@saas/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@saas/ui/card'
import { Badge } from '@saas/ui/badge'
import { useI18n } from '@/contexts/i18n-context'
import { formatMoney } from '@/lib/format'
import type { BillingTierDTO, PriceDTO, ValidateDiscountCodeResponse } from '@saas/shared'
import { Check, Tag } from 'lucide-react'

interface PricingCardProps {
  billingTier: BillingTierDTO
  currentTierSlug?: string
  selectedInterval: 'month' | 'year'
  selectedCurrency: string
  onSubscribe: (priceId: string) => void
  isLoading?: boolean
  discountValidation?: ValidateDiscountCodeResponse
  /** False once the workspace has had a free trial: the trial of the price is then not offered */
  trialAvailable?: boolean
}

export function PricingCard({
  billingTier,
  currentTierSlug,
  selectedInterval,
  selectedCurrency,
  onSubscribe,
  isLoading,
  discountValidation,
  trialAvailable = true,
}: PricingCardProps): React.ReactElement {
  const { locale, t } = useI18n('skeleton')
  const formatPrice = (amount: number, currency: string): string =>
    formatMoney(amount, currency, locale, { hideZeroDecimals: true })
  const { tier, prices } = billingTier
  const isCurrentTier = tier.slug === currentTierSlug
  const isFree = tier.slug === 'free'

  // Find the matching price
  const matchingPrice = prices.find(
    (p: PriceDTO) => p.interval === selectedInterval && p.currency === selectedCurrency && p.isActive
  )

  // Parse features from tier
  const features: string[] = []
  if (tier.features) {
    const featuresObj = tier.features as Record<string, unknown>
    Object.entries(featuresObj).forEach(([key, value]) => {
      if (typeof value === 'boolean' && value) {
        features.push(key.replace(/_/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase()))
      } else if (typeof value === 'number') {
        features.push(`${value} ${key.replace(/_/g, ' ')}`)
      } else if (typeof value === 'string') {
        features.push(value)
      }
    })
  }

  const handleSubscribe = (): void => {
    if (matchingPrice) {
      // The priceId passed to checkout should be the provider price ID
      // We need to look this up - for now we use the local price ID
      onSubscribe(matchingPrice.id.toString())
    }
  }

  return (
    <Card className={`flex flex-col ${isCurrentTier ? 'border-primary ring-2 ring-primary' : ''}`}>
      <CardHeader>
        <CardTitle className="flex items-center justify-between">
          {tier.name}
          {isCurrentTier && (
            <span className="text-sm font-normal text-primary bg-primary/10 px-2 py-1 rounded">
              {t('billing.currentPlan')}
            </span>
          )}
        </CardTitle>
        <CardDescription>{tier.description || t('billing.tierFeatures', { tier: tier.name })}</CardDescription>
      </CardHeader>
      <CardContent className="flex-1">
        <div className="mb-6">
          {isFree ? (
            <div className="text-3xl font-bold">{t('billing.free')}</div>
          ) : matchingPrice ? (
            <div>
              {discountValidation ? (
                <>
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-xl text-muted-foreground line-through">
                      {formatPrice(discountValidation.originalAmount, matchingPrice.currency)}
                    </span>
                    <Badge variant="secondary" className="text-xs">
                      <Tag className="h-3 w-3 mr-1" />
                      {discountValidation.discountCode?.discountType === 'percent'
                        ? `${discountValidation.discountCode.discountValue}% ${t('billing.off')}`
                        : `${formatPrice(discountValidation.discountApplied, matchingPrice.currency)} ${t('billing.off')}`}
                    </Badge>
                  </div>
                  <span className="text-3xl font-bold text-green-600">
                    {formatPrice(discountValidation.discountedAmount, matchingPrice.currency)}
                  </span>
                </>
              ) : (
                <span className="text-3xl font-bold">{formatPrice(matchingPrice.unitAmount, matchingPrice.currency)}</span>
              )}
              <span className="text-muted-foreground">
                {t(selectedInterval === 'month' ? 'billing.perMonth' : 'billing.perYear')}
              </span>
              {matchingPrice.taxBehavior === 'exclusive' && (
                <span className="text-sm text-muted-foreground block">{t('billing.applicableTaxes')}</span>
              )}
              {trialAvailable && matchingPrice.trialDays ? (
                <div className="mt-2">
                  <Badge variant="secondary">
                    {t('billing.trialDays', { count: matchingPrice.trialDays })}
                  </Badge>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="text-muted-foreground">{t('billing.priceUnavailable')}</div>
          )}
        </div>

        {tier.maxTeamMembers !== null && tier.maxTeamMembers > 0 && (
          <p className="text-sm text-muted-foreground mb-4">
            {t('billing.upToTeamMembers', { count: tier.maxTeamMembers })}
          </p>
        )}

        <ul className="space-y-2">
          {features.map((feature, index) => (
            <li key={index} className="flex items-center gap-2 text-sm">
              <Check className="h-4 w-4 text-primary" />
              {feature}
            </li>
          ))}
        </ul>
      </CardContent>
      <CardFooter>
        {isFree ? (
          <Button variant="outline" className="w-full" disabled>
            {isCurrentTier ? t('billing.currentPlan') : t('billing.freeForever')}
          </Button>
        ) : isCurrentTier ? (
          <Button variant="outline" className="w-full" disabled>
            {t('billing.currentPlan')}
          </Button>
        ) : (
          <Button
            className="w-full"
            onClick={handleSubscribe}
            disabled={isLoading || !matchingPrice}
          >
            {isLoading ? t('common.loading') : t('billing.upgradeToTier', { tier: tier.name })}
          </Button>
        )}
      </CardFooter>
    </Card>
  )
}
