import { test } from '@japa/runner'
import { encryptionMasterKey, findSecretWarnings } from '#utils/env_rules'

const STRONG = 'a'.repeat(32)
const SHORT = 'a'.repeat(31)

test.group('encryptionMasterKey', (group) => {
  const originalNodeEnv = process.env.NODE_ENV

  group.each.teardown(() => {
    process.env.NODE_ENV = originalNodeEnv
  })

  test('is optional in every environment', ({ assert }) => {
    for (const nodeEnv of ['development', 'production']) {
      process.env.NODE_ENV = nodeEnv
      assert.isUndefined(encryptionMasterKey('ENCRYPTION_MASTER_KEY'))
      assert.isUndefined(encryptionMasterKey('ENCRYPTION_MASTER_KEY', ''))
    }
  })

  test('accepts one key or a rotation list of at least 32 characters each', ({ assert }) => {
    for (const value of [STRONG, `${STRONG}, ${STRONG}`]) {
      assert.equal(encryptionMasterKey('ENCRYPTION_MASTER_KEY', value), value)
    }
  })

  test('refuses a short key in every environment, without printing it', ({ assert }) => {
    for (const nodeEnv of ['development', 'production']) {
      process.env.NODE_ENV = nodeEnv
      for (const value of [SHORT, `${SHORT},${STRONG}`, `${STRONG},${SHORT}`, `${STRONG},`]) {
        assert.throws(
          () => encryptionMasterKey('ENCRYPTION_MASTER_KEY', value),
          /"ENCRYPTION_MASTER_KEY" must be at least 32 characters/
        )
      }
    }
    try {
      encryptionMasterKey('ENCRYPTION_MASTER_KEY', 'changeme')
    } catch (error) {
      assert.notInclude(String(error), 'changeme')
    }
  })
})

test.group('findSecretWarnings', () => {
  test('is silent when every secret is dedicated and strong', ({ assert }) => {
    const warnings = findSecretWarnings({
      appKey: STRONG,
      userCookieSecret: 'secret',
      encryptionMasterKey: STRONG,
    })

    assert.deepEqual(warnings, [])
  })

  test('names each variable once, without printing a key', ({ assert }) => {
    const warnings = findSecretWarnings({ appKey: 'changeme' })

    assert.lengthOf(warnings, 3)
    assert.match(warnings[0], /^APP_KEY is shorter than 32 characters/)
    assert.match(warnings[1], /^USER_COOKIE_SECRET is not set/)
    assert.match(warnings[2], /^ENCRYPTION_MASTER_KEY is not set/)
    assert.notInclude(warnings.join(), 'changeme')
  })

  test('accepts a rotation list in APP_KEY only when every key is strong', ({ assert }) => {
    const others = { userCookieSecret: 'secret', encryptionMasterKey: STRONG }

    assert.lengthOf(findSecretWarnings({ appKey: `${STRONG},${STRONG}`, ...others }), 0)
    assert.lengthOf(findSecretWarnings({ appKey: `${STRONG},${SHORT}`, ...others }), 1)
  })
})
