/**
 * Format an amount stored in the smallest unit of its currency (cents, but whole yen).
 * `hideZeroDecimals` shows $20 instead of $20.00, and still $19.90.
 */
export function formatMoney(
  minorUnits: number,
  currency: string,
  locale: string,
  { hideZeroDecimals = false }: { hideZeroDecimals?: boolean } = {},
): string {
  const style = { style: "currency", currency: currency.toUpperCase() } as const
  const digits = new Intl.NumberFormat(locale, style).resolvedOptions().maximumFractionDigits ?? 2
  const amount = minorUnits / 10 ** digits

  return new Intl.NumberFormat(locale, {
    ...style,
    minimumFractionDigits: hideZeroDecimals && Number.isInteger(amount) ? 0 : digits,
  }).format(amount)
}

export function formatDate(value: string, locale: string): string {
  return new Date(value).toLocaleDateString(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
  })
}

export function formatDateTime(value: string, locale: string): string {
  return new Date(value).toLocaleDateString(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}
