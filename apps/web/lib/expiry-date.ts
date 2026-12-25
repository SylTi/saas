/**
 * An expiry date means "valid through the end of that day" in the API server's timezone (TZ, UTC by
 * default). The API reads a date-time without offset in that timezone and returns it with that
 * offset, so the calendar day is the date part of the string and must not go through browser time.
 */
export function toExpiryDateInput(expiresAt: string): string {
  return expiresAt.split("T")[0]
}

export function toExpiryDateTime(date: string): string {
  return `${date} 23:59:59`
}

export function formatExpiryDay(expiresAt: string, locale: string): string {
  return new Date(toExpiryDateInput(expiresAt)).toLocaleDateString(locale, { timeZone: "UTC" })
}
