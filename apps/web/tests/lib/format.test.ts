import { describe, expect, it } from 'vitest'
import { formatDate, formatDateTime, formatMoney } from '@/lib/format'

/** Intl separates with (narrow) no-break spaces, depending on the ICU version */
function plainSpaces(text: string): string {
  return text.replace(/\s/g, ' ')
}

describe('formatMoney', () => {
  it('formats cents', () => {
    expect(formatMoney(1999, 'usd', 'en')).toBe('$19.99')
    expect(formatMoney(2000, 'usd', 'en')).toBe('$20.00')
  })

  it('follows the locale', () => {
    expect(plainSpaces(formatMoney(123456, 'eur', 'fr'))).toBe('1 234,56 €')
  })

  it('does not divide a currency that has no decimals', () => {
    expect(formatMoney(1000, 'jpy', 'en')).toBe('¥1,000')
  })

  it('hides decimals only when they are zero', () => {
    expect(formatMoney(2000, 'usd', 'en', { hideZeroDecimals: true })).toBe('$20')
    expect(formatMoney(1990, 'usd', 'en', { hideZeroDecimals: true })).toBe('$19.90')
  })
})

describe('date formatters', () => {
  const noon = '2026-01-05T12:00:00'

  it('follows the locale', () => {
    expect(formatDate(noon, 'en')).toBe('Jan 5, 2026')
    expect(formatDate(noon, 'fr')).toBe('5 janv. 2026')
  })

  it('adds the time', () => {
    expect(plainSpaces(formatDateTime(noon, 'en'))).toBe('Jan 5, 2026, 12:00 PM')
  })
})
