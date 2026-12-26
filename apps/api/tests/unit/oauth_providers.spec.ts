import { test } from '@japa/runner'
import sinon from 'sinon'
import env from '#start/env'
import { oauthProviders } from '#services/oauth_providers'

function setEnv(sandbox: sinon.SinonSandbox, values: Record<string, string>): void {
  sandbox
    .stub(env, 'get')
    .callsFake(((key: string, defaultValue?: unknown) => values[key] ?? defaultValue) as never)
}

test.group('oauthProviders', (group) => {
  const sandbox = sinon.createSandbox()
  group.each.teardown(() => sandbox.restore())

  test('enables no provider without credentials', ({ assert }) => {
    setEnv(sandbox, {})

    assert.deepEqual(oauthProviders.enabled(), [])
    assert.isFalse(oauthProviders.isEnabled('google'))
  })

  test('enables a provider only when its client id and secret are both set', ({ assert }) => {
    setEnv(sandbox, {
      GOOGLE_CLIENT_ID: 'google-id',
      GOOGLE_CLIENT_SECRET: 'google-secret',
      GITHUB_CLIENT_ID: 'github-id',
      GITHUB_CLIENT_SECRET: ' ',
    })

    assert.deepEqual(oauthProviders.enabled(), ['google'])
    assert.isTrue(oauthProviders.isEnabled('google'))
    assert.isFalse(oauthProviders.isEnabled('github'))
  })

  test('enables every configured provider', ({ assert }) => {
    setEnv(sandbox, {
      GOOGLE_CLIENT_ID: 'google-id',
      GOOGLE_CLIENT_SECRET: 'google-secret',
      GITHUB_CLIENT_ID: 'github-id',
      GITHUB_CLIENT_SECRET: 'github-secret',
    })

    assert.deepEqual(oauthProviders.enabled(), ['google', 'github'])
  })

  test('knows a disabled provider, but not an unknown one', ({ assert }) => {
    setEnv(sandbox, {})

    assert.isTrue(oauthProviders.isSupported('github'))
    assert.isFalse(oauthProviders.isSupported('myspace'))
    assert.isFalse(oauthProviders.isEnabled('myspace'))
  })
})
