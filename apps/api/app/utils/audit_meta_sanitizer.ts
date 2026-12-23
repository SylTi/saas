const MAX_DEPTH = 8
const MAX_KEY_LENGTH = 200
const MAX_STRING_LENGTH = 2_000
/** Approximate characters kept per event */
const MAX_META_SIZE = 32_000

const REDACTED = '[REDACTED]'
const TRUNCATED = '[TRUNCATED]'
const BINARY = '[BINARY]'

/**
 * Matched anywhere in a key, whatever its casing and separators.
 */
const SENSITIVE_TERMS = [
  'password',
  'passwd',
  'passphrase',
  'secret',
  'token',
  'apikey',
  'accesskey',
  'privatekey',
  'credential',
  'authorization',
  'cookie',
  'creditcard',
  'cardnumber',
  'email',
  'phone',
  'address',
]

/**
 * Keys that contain a sensitive term but hold a row id.
 */
const SAFE_KEYS = new Set(['tokenid', 'tokenowneruserid'])

interface Budget {
  remaining: number
}

/**
 * Redact sensitive keys at any level, and bound the depth and size of the metadata.
 *
 * Returns plain JSON data. Never throws: metadata that cannot be read must not lose the event.
 */
export function sanitizeAuditMeta(meta: Record<string, unknown>): Record<string, unknown> {
  try {
    return sanitizeRecord(meta, 0, { remaining: MAX_META_SIZE })
  } catch {
    return { _error: 'Metadata could not be serialized' }
  }
}

/**
 * "userSSN", "user_ssn" and "user-ssn" all give ["user", "ssn"]
 */
function splitWords(key: string): string[] {
  return key
    .normalize('NFKC')
    .replace(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/g, ' ')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

function isSensitive(key: string, value: unknown): boolean {
  // A flag or an empty value reveals nothing
  if (value === null || value === undefined || typeof value === 'boolean') return false

  const words = splitWords(key)
  const compact = words.join('')
  if (SAFE_KEYS.has(compact)) return false
  // "tokenCount", "maxTokensPerUser"
  if (typeof value === 'number' && (words[0] === 'max' || words.at(-1) === 'count')) return false

  return (
    // Too short to be matched inside a word ("businessName" contains "ssn")
    compact === 'ssn' ||
    words.includes('ssn') ||
    SENSITIVE_TERMS.some((term) => compact.includes(term))
  )
}

/**
 * @returns undefined for values that JSON cannot represent
 */
function sanitizeValue(value: unknown, depth: number, budget: Budget): unknown {
  switch (typeof value) {
    case 'string':
      return sanitizeString(value, budget)
    case 'bigint':
      return sanitizeString(value.toString(), budget)
    case 'number':
    case 'boolean':
      budget.remaining -= 8
      return value
    case 'object':
      if (value === null) {
        budget.remaining -= 4
        return null
      }
      return sanitizeObject(value, depth, budget)
    default:
      return undefined
  }
}

function sanitizeObject(value: object, depth: number, budget: Budget): unknown {
  if (depth >= MAX_DEPTH) return placeholder(TRUNCATED, budget)
  // Before toJSON: a Buffer would list its bytes
  if (ArrayBuffer.isView(value)) return placeholder(BINARY, budget)
  if (Array.isArray(value)) return sanitizeArray(value, depth, budget)
  // Date, Luxon DateTime, models...
  if ('toJSON' in value && typeof value.toJSON === 'function') {
    return sanitizeValue(value.toJSON(), depth + 1, budget)
  }
  return sanitizeRecord(value, depth, budget)
}

function sanitizeArray(values: unknown[], depth: number, budget: Budget): unknown[] {
  const result: unknown[] = []
  for (const value of values) {
    if (budget.remaining <= 0) {
      result.push(TRUNCATED)
      break
    }
    budget.remaining -= 2
    result.push(sanitizeValue(value, depth + 1, budget) ?? null)
  }
  return result
}

function sanitizeRecord(record: object, depth: number, budget: Budget): Record<string, unknown> {
  const entries: Array<[string, unknown]> = []
  for (const [key, value] of Object.entries(record)) {
    if (budget.remaining <= 0) {
      entries.push(['_truncated', true])
      break
    }
    const name = toStorableText(key.slice(0, MAX_KEY_LENGTH))
    budget.remaining -= name.length + 2
    entries.push([
      name,
      isSensitive(key, value)
        ? placeholder(REDACTED, budget)
        : sanitizeValue(value, depth + 1, budget),
    ])
  }
  // fromEntries defines own properties, so a "__proto__" key stays plain data
  return Object.fromEntries(entries)
}

function placeholder(text: string, budget: Budget): string {
  budget.remaining -= text.length
  return text
}

function sanitizeString(value: string, budget: Budget): string {
  const limit = Math.min(MAX_STRING_LENGTH, Math.max(budget.remaining, 0))
  budget.remaining -= Math.min(value.length, limit)
  return toStorableText(value.length > limit ? value.slice(0, limit) + TRUNCATED : value)
}

/**
 * PostgreSQL rejects NUL characters and lone surrogates in jsonb.
 */
function toStorableText(value: string): string {
  return value.replaceAll('\0', '').toWellFormed()
}
