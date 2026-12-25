import { test } from '@japa/runner'
import {
  redactSensitiveConfig,
  restoreRedactedConfig,
  UnknownRedactedValueError,
} from '#services/plugins/config_redaction'

test.group('config_redaction', () => {
  test('redacts sensitive keys recursively', ({ assert }) => {
    const redacted = redactSensitiveConfig({
      apiKey: 'plain-key',
      nested: {
        secretAccessKey: 'super-secret',
        password: 'p@ss',
      },
      array: [{ signingSecret: 'sign-me' }],
    }) as Record<string, unknown>

    assert.equal(redacted.apiKey, '[REDACTED]')
    assert.deepEqual(redacted.nested, {
      secretAccessKey: '[REDACTED]',
      password: '[REDACTED]',
    })
    assert.deepEqual(redacted.array, [{ signingSecret: '[REDACTED]' }])
  })

  test('keeps non-sensitive keys untouched', ({ assert }) => {
    const source = {
      maxTokens: 4096,
      featureFlags: {
        booking: true,
      },
    }

    const redacted = redactSensitiveConfig(source)
    assert.deepEqual(redacted, source)
  })

  test('redacts the key {$self}')
    .with(['token', 'authToken', 'api_token', 'credentials', 'connectionString', 'accountKey'])
    .run(({ assert }, key) => {
      assert.deepEqual(redactSensitiveConfig({ [key]: 'value' }), { [key]: '[REDACTED]' })
    })

  test('restores the stored secrets of a config that was read and sent back', ({ assert }) => {
    const stored = {
      enabled: false,
      storage: { secretAccessKey: 'stored-secret', bucket: 'files' },
      hooks: [{ signingSecret: 'first' }, { signingSecret: 'second' }],
      credentials: { user: 'a', pass: 'b' },
    }
    const incoming = {
      ...(redactSensitiveConfig(stored) as Record<string, unknown>),
      enabled: true,
    }

    assert.deepEqual(restoreRedactedConfig(incoming, stored), { ...stored, enabled: true })
  })

  test('keeps a secret that was replaced', ({ assert }) => {
    assert.deepEqual(restoreRedactedConfig({ apiKey: 'new' }, { apiKey: 'old' }), {
      apiKey: 'new',
    })
  })

  test('rejects a placeholder without a stored value', ({ assert }) => {
    const restore = (): unknown =>
      restoreRedactedConfig({ storage: { apiKey: '[REDACTED]' } }, { storage: {} })

    assert.throws(
      restore,
      '"storage.apiKey" contains the [REDACTED] placeholder but has no stored value'
    )
    try {
      restore()
    } catch (error) {
      assert.instanceOf(error, UnknownRedactedValueError)
    }
  })
})
