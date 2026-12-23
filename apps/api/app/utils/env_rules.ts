const MIN_KEY_LENGTH = 32

export interface SecretSettings {
  appKey: string
  userCookieSecret?: string
  encryptionMasterKey?: string
}

/** Key material is one key, or several comma-separated keys for rotation */
function hasShortKey(value: string): boolean {
  return value.split(',').some((key) => key.trim().length < MIN_KEY_LENGTH)
}

/**
 * Validates ENCRYPTION_MASTER_KEY: optional, strong when set.
 * EncryptionService refuses shorter keys at first use; this reports them at startup.
 */
export function encryptionMasterKey(name: string, value?: string): string | undefined {
  if (!value) {
    return undefined
  }
  if (hasShortKey(value)) {
    throw new Error(
      `Every key in "${name}" must be at least ${MIN_KEY_LENGTH} characters long. ` +
        'Generate one with: node ace generate:key'
    )
  }
  return value
}

/**
 * Describes each secret that works but weakens a production deployment.
 *
 * @returns One warning per variable, never containing the value itself
 */
export function findSecretWarnings(settings: SecretSettings): string[] {
  const warnings: string[] = []

  if (hasShortKey(settings.appKey)) {
    warnings.push(
      `APP_KEY is shorter than ${MIN_KEY_LENGTH} characters: sessions and signed links are easier ` +
        'to forge, and encryption fails when it relies on this key.'
    )
  }
  if (!settings.userCookieSecret) {
    warnings.push(
      'USER_COOKIE_SECRET is not set, APP_KEY is used instead: the web server then holds the key ' +
        'that protects API sessions. Set the same dedicated value on both servers.'
    )
  }
  if (!settings.encryptionMasterKey) {
    warnings.push(
      'ENCRYPTION_MASTER_KEY is not set, APP_KEY is used instead: changing APP_KEY makes stored ' +
        'encrypted data unreadable. Set it to the current APP_KEY value, then rotate it.'
    )
  }

  return warnings
}
