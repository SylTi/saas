/**
 * Defensive readers for (already signature-verified) provider webhook payloads.
 */

export type PayloadRecord = Record<string, unknown>

export function asRecord(value: unknown): PayloadRecord | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null
  }
  return value as PayloadRecord
}

/**
 * First non-empty string (or finite number, stringified) among `keys`.
 */
export function readString(record: PayloadRecord | null, ...keys: string[]): string | null {
  if (!record) return null
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.length > 0) return value
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return null
}

/**
 * First non-negative integer amount (minor units) among `keys`; accepts
 * numeric strings (Paddle sends amounts as strings).
 */
export function readAmount(record: PayloadRecord | null, ...keys: string[]): number | null {
  const raw = readString(record, ...keys)
  if (raw === null || !/^\d+$/.test(raw)) return null
  const value = Number(raw)
  return Number.isSafeInteger(value) ? value : null
}

/**
 * ID of a field that is either an ID string or an expanded object (Stripe).
 */
export function readId(record: PayloadRecord | null, key: string): string | null {
  if (!record) return null
  return readString(record, key) ?? readString(asRecord(record[key]), 'id')
}
