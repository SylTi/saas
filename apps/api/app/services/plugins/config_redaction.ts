const REDACTED = '[REDACTED]'

// "token" only matches as a suffix so that settings such as maxTokens stay visible
const SENSITIVE_KEY_PATTERN =
  /(secret|password|apikey|privatekey|accountkey|accesstoken|refreshtoken|bearertoken|sastoken|credential|connectionstring|token$)/i

function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item))
  }

  if (!value || typeof value !== 'object') {
    return value
  }

  const source = value as Record<string, unknown>
  const redacted: Record<string, unknown> = {}

  for (const [key, nestedValue] of Object.entries(source)) {
    const normalizedKey = key.replace(/[^a-zA-Z0-9]/g, '').toLowerCase()
    if (SENSITIVE_KEY_PATTERN.test(normalizedKey)) {
      redacted[key] = REDACTED
      continue
    }

    redacted[key] = redactValue(nestedValue)
  }

  return redacted
}

export function redactSensitiveConfig(config: unknown): unknown {
  return redactValue(config)
}

/**
 * Thrown when a redaction placeholder is sent back for a value that was never stored.
 */
export class UnknownRedactedValueError extends Error {
  constructor(path: string) {
    super(`"${path}" contains the ${REDACTED} placeholder but has no stored value`)
    this.name = 'UnknownRedactedValueError'
  }
}

function restoreValue(incoming: unknown, stored: unknown, path: string): unknown {
  if (incoming === REDACTED) {
    if (stored === undefined || stored === null) {
      throw new UnknownRedactedValueError(path)
    }
    return stored
  }

  if (Array.isArray(incoming)) {
    const storedItems: unknown[] = Array.isArray(stored) ? stored : []
    return incoming.map((item, index) =>
      restoreValue(item, storedItems[index], `${path}[${index}]`)
    )
  }

  if (!incoming || typeof incoming !== 'object') {
    return incoming
  }

  return restoreRedactedConfig(incoming as Record<string, unknown>, stored, `${path}.`)
}

/**
 * Put the stored secrets back into a config that was read redacted and sent back.
 * Array items are matched by index.
 *
 * @throws {UnknownRedactedValueError} If a placeholder has no stored value
 */
export function restoreRedactedConfig(
  incoming: Record<string, unknown>,
  stored: unknown,
  pathPrefix = ''
): Record<string, unknown> {
  const storedConfig = new Map(
    stored && typeof stored === 'object' && !Array.isArray(stored) ? Object.entries(stored) : []
  )

  return Object.fromEntries(
    Object.entries(incoming).map(([key, value]) => [
      key,
      restoreValue(value, storedConfig.get(key), `${pathPrefix}${key}`),
    ])
  )
}
