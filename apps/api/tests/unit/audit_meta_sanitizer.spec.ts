import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { sanitizeAuditMeta } from '#utils/audit_meta_sanitizer'

type Meta = Record<string, unknown>

const REDACTED = '[REDACTED]'

test.group('Audit metadata sanitizer', () => {
  test('redacts {label}')
    .with<Array<{ label: string; meta: Meta; expected: Meta }>>([
      {
        label: 'a top-level secret',
        meta: { password: 'x' },
        expected: { password: REDACTED },
      },
      {
        label: 'a secret in a nested object',
        meta: { a: { b: { token: 'x' } } },
        expected: { a: { b: { token: REDACTED } } },
      },
      {
        label: 'a secret in an array',
        meta: { items: [{ token: 'x' }] },
        expected: { items: [{ token: REDACTED }] },
      },
      {
        label: 'a secret in nested arrays',
        meta: { rows: [[{ secret: 'x' }]] },
        expected: { rows: [[{ secret: REDACTED }]] },
      },
      {
        label: 'any casing',
        meta: { APIKEY: 'x', Access_TOKEN: 'x' },
        expected: { APIKEY: REDACTED, Access_TOKEN: REDACTED },
      },
      {
        label: 'any separator',
        meta: { 'api-key': 'x', 'refresh.token': 'x' },
        expected: { 'api-key': REDACTED, 'refresh.token': REDACTED },
      },
      {
        label: 'a whole object under a sensitive key',
        meta: { credentials: { user: 'x' } },
        expected: { credentials: REDACTED },
      },
      {
        label: 'numbers under a sensitive key',
        meta: { phone: 5551234, ssn: 123 },
        expected: { phone: REDACTED, ssn: REDACTED },
      },
      {
        label: 'compound names',
        meta: { userSsn: 'x', SSNValue: 'x', newEmail: 'a@b.c' },
        expected: { userSsn: REDACTED, SSNValue: REDACTED, newEmail: REDACTED },
      },
      {
        label: 'text under a key that looks like a quantity',
        meta: { maxToken: 'x', tokenCount: 'x' },
        expected: { maxToken: REDACTED, tokenCount: REDACTED },
      },
    ])
    .run(({ assert }, { meta, expected }) => {
      assert.deepEqual(sanitizeAuditMeta(meta), expected)
    })

  test('keeps {label}')
    .with<Array<{ label: string; meta: Meta }>>([
      {
        label: 'quantities',
        meta: { max_tokens_per_user: 5, tokenCount: 3 },
      },
      {
        label: 'row ids',
        meta: { tokenId: 'c0a8', tokenOwnerUserId: 7 },
      },
      {
        label: 'flags and empty values',
        meta: { emailVerified: true, passwordHash: null },
      },
      {
        label: 'words that only contain a short term',
        meta: { businessName: 'Acme' },
      },
      {
        label: 'ordinary data',
        meta: { a: [1, 'two', { three: false }], b: null },
      },
    ])
    .run(({ assert }, { meta }) => {
      assert.deepEqual(sanitizeAuditMeta(meta), meta)
    })

  test('converts values to what JSON can store', ({ assert }) => {
    const iso = '2026-01-02T03:04:05.000Z'
    const meta = {
      date: new Date(iso),
      luxon: DateTime.fromISO(iso, { zone: 'utc' }),
      big: 10n,
      buffer: Buffer.from('secret'),
      text: 'a\0b\ud800',
      skipped: undefined,
    }

    const stored = JSON.parse(JSON.stringify(sanitizeAuditMeta(meta))) as unknown

    assert.deepEqual(stored, {
      date: iso,
      luxon: iso,
      big: '10',
      buffer: '[BINARY]',
      text: 'ab\ufffd',
    })
  })

  test('a "__proto__" key stays plain data', ({ assert }) => {
    const meta = JSON.parse('{"__proto__": {"token": "x"}}') as Record<string, unknown>

    assert.equal(JSON.stringify(sanitizeAuditMeta(meta)), `{"__proto__":{"token":"${REDACTED}"}}`)
  })

  test('a class instance keeps its own fields and redacts them', ({ assert }) => {
    class Connection {
      host = 'db'
      password = 'x'
    }

    assert.deepEqual(sanitizeAuditMeta({ connection: new Connection() }), {
      connection: { host: 'db', password: REDACTED },
    })
  })

  test('does not change the metadata it receives', ({ assert }) => {
    const meta = { items: [{ token: 'x' }] }

    sanitizeAuditMeta(meta)

    assert.deepEqual(meta, { items: [{ token: 'x' }] })
  })

  test('bounds circular references', ({ assert }) => {
    const meta: Record<string, unknown> = { name: 'loop' }
    meta.self = meta

    assert.include(JSON.stringify(sanitizeAuditMeta(meta)), '[TRUNCATED]')
  })

  test('bounds the size of strings and of the whole metadata', ({ assert }) => {
    const long = sanitizeAuditMeta({ text: 'x'.repeat(100_000) })
    assert.isBelow(JSON.stringify(long).length, 2_100)

    const wide = sanitizeAuditMeta({ rows: Array.from({ length: 100_000 }, () => 'x'.repeat(50)) })
    assert.isBelow(JSON.stringify(wide).length, 40_000)
  })

  test('bounds the metadata when it holds {label}')
    .with<Array<{ label: string; item: unknown }>>([
      { label: 'redacted values', item: { token: 'x' } },
      { label: 'binary values', item: Buffer.from('x') },
      { label: 'empty values', item: null },
    ])
    .run(({ assert }, { item }) => {
      const meta = sanitizeAuditMeta({ items: Array.from({ length: 100_000 }, () => item) })

      assert.isBelow(JSON.stringify(meta).length, 64_000)
    })

  test('bounds an array that contains itself several times', ({ assert }) => {
    const loop: unknown[] = []
    loop.push(...Array.from({ length: 9 }, () => loop))

    assert.isBelow(JSON.stringify(sanitizeAuditMeta({ loop })).length, 64_000)
  })

  test('metadata that cannot be read does not throw', ({ assert }) => {
    const meta = {
      get broken(): string {
        throw new Error('unreadable')
      },
    }

    assert.property(sanitizeAuditMeta(meta), '_error')
  })
})
