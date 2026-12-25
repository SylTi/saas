import { test } from '@japa/runner'
import User from '#models/user'
import { SignInPolicy, SignInPolicyUnavailableError } from '#services/sign_in_policy'

const attempt = { user: new User(), method: 'password' as const }

test.group('SignInPolicy', () => {
  test('allows the sign-in when no extension is installed', async ({ assert }) => {
    const policy = new SignInPolicy(async () => null)

    assert.isNull(await policy.check(attempt))
  })

  test('returns the denial of the extension', async ({ assert }) => {
    const denial = { error: 'Denied', message: 'Use another method' }
    const policy = new SignInPolicy(async () => ({ checkSignIn: async () => denial }))

    assert.deepEqual(await policy.check(attempt), denial)
  })

  test('refuses with a 503 when the extension fails', async ({ assert }) => {
    const policies = [
      new SignInPolicy(() => Promise.reject(new Error('cannot load'))),
      new SignInPolicy(async () => ({
        checkSignIn: () => Promise.reject(new Error('database error')),
      })),
    ]

    for (const policy of policies) {
      const error = await policy.check(attempt).catch((reason: unknown) => reason)
      assert.instanceOf(error, SignInPolicyUnavailableError)
      assert.equal((error as SignInPolicyUnavailableError).status, 503)
    }
  })
})
