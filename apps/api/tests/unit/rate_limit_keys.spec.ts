import { test } from '@japa/runner'
import type { HttpContext } from '@adonisjs/core/http'
import {
  emailAccountKey,
  forgotPasswordKey,
  loginAccountKey,
  mfaChallengeKey,
  userKey,
} from '#utils/rate_limit_keys'

function createContext(ip: string, userId?: number): HttpContext {
  return {
    request: { ip: () => ip },
    auth: { user: userId === undefined ? undefined : { id: userId } },
  } as unknown as HttpContext
}

test.group('userKey', () => {
  test('follows the user across addresses', ({ assert }) => {
    assert.equal(userKey(createContext('203.0.113.7', 42)), 'user_42')
    assert.equal(userKey(createContext('198.51.100.1', 42)), 'user_42')
  })

  test('falls back to the address for a guest', ({ assert }) => {
    assert.equal(userKey(createContext('203.0.113.7')), 'ip_203.0.113.7')
  })
})

test.group('forgotPasswordKey', () => {
  test('counts the public form by address and a signed-in request by user', ({ assert }) => {
    assert.equal(forgotPasswordKey(createContext('203.0.113.7')), 'forgot_203.0.113.7')
    assert.equal(forgotPasswordKey(createContext('203.0.113.7', 42)), 'user_42')
  })
})

test.group('mfaChallengeKey', () => {
  function createChallenge(ip: string, userId?: number): HttpContext {
    const pending = userId === undefined ? undefined : { userId }
    return {
      request: { ip: () => ip },
      session: { get: (key: string) => (key === 'pending_mfa' ? pending : undefined) },
    } as unknown as HttpContext
  }

  test('follows the account being signed in to across addresses', ({ assert }) => {
    assert.equal(mfaChallengeKey(createChallenge('203.0.113.7', 42)), 'user_42')
    assert.equal(mfaChallengeKey(createChallenge('198.51.100.1', 42)), 'user_42')
  })

  test('falls back to the address without a pending sign-in', ({ assert }) => {
    assert.equal(mfaChallengeKey(createChallenge('203.0.113.7')), 'ip_203.0.113.7')
  })
})

test.group('loginAccountKey', () => {
  const login = (email: string): Record<string, string> => ({ email, password: 'secret' })

  test('follows the account across addresses', async ({ assert }) => {
    assert.equal(
      await loginAccountKey(login('victim@example.com'), '203.0.113.7'),
      await loginAccountKey(login('victim@example.com'), '198.51.100.1')
    )
  })

  test('gives every spelling of the same account one key', async ({ assert }) => {
    const key = await loginAccountKey(login('victim@gmail.com'), '203.0.113.7')

    assert.equal(await loginAccountKey(login('VICTIM@Gmail.com'), '203.0.113.7'), key)
    assert.equal(await loginAccountKey(login('v.ictim+1@gmail.com'), '203.0.113.7'), key)
  })

  test('is the key of the email itself', async ({ assert }) => {
    assert.equal(
      await loginAccountKey(login('victim@example.com'), '203.0.113.7'),
      await emailAccountKey('victim@example.com')
    )
  })

  test('accepts an address without a canonical form', async ({ assert }) => {
    assert.match(await loginAccountKey(login('+tag@gmail.com'), '203.0.113.7'), /^[0-9a-f]{64}$/)
  })

  test('separates accounts and does not contain the email', async ({ assert }) => {
    const key = await loginAccountKey(login('victim@example.com'), '203.0.113.7')

    assert.match(key, /^[0-9a-f]{64}$/)
    assert.notEqual(await loginAccountKey(login('other@example.com'), '203.0.113.7'), key)
  })

  test('counts a body the login route rejects per address', async ({ assert }) => {
    assert.equal(await loginAccountKey({}, '203.0.113.7'), 'invalid_203.0.113.7')
    assert.equal(
      await loginAccountKey({ email: 'victim@example.com' }, '203.0.113.7'),
      'invalid_203.0.113.7'
    )
  })
})
