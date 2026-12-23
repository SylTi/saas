import { test } from '@japa/runner'
import { resolveRuntimeCredentials, resolveTlsOptions } from '#utils/database_options'

const OWNER = { user: 'postgres', password: 'owner-secret' }
const RUNTIME = { user: 'app_user', password: 'runtime-secret' }

test.group('Database options', () => {
  test('keeps connecting as the owner until RLS enforcement is enabled', ({ assert }) => {
    assert.deepEqual(resolveRuntimeCredentials(undefined, OWNER, RUNTIME), OWNER)
    assert.deepEqual(resolveRuntimeCredentials('false', OWNER, RUNTIME), OWNER)
    assert.deepEqual(resolveRuntimeCredentials(false, OWNER, RUNTIME), OWNER)
  })

  test('connects as the runtime role when RLS enforcement is enabled', ({ assert }) => {
    assert.deepEqual(resolveRuntimeCredentials('true', OWNER, RUNTIME), RUNTIME)
    assert.deepEqual(resolveRuntimeCredentials(true, OWNER, RUNTIME), RUNTIME)
  })

  test('refuses to enforce RLS without a runtime role', ({ assert }) => {
    assert.throws(
      () => resolveRuntimeCredentials('true', OWNER, { user: undefined, password: undefined }),
      'DB_ENFORCE_RLS is enabled but DB_APP_USER is not set'
    )
  })

  test('leaves TLS to the driver when nothing is configured', ({ assert }) => {
    assert.isUndefined(resolveTlsOptions(undefined, undefined))
  })

  test('disables TLS explicitly', ({ assert }) => {
    assert.isFalse(resolveTlsOptions('false', undefined))
    assert.isFalse(resolveTlsOptions(false, 'certificate'))
  })

  test('always verifies the server certificate', ({ assert }) => {
    assert.deepEqual(resolveTlsOptions('true', undefined), { rejectUnauthorized: true })
    assert.deepEqual(resolveTlsOptions(true, 'line 1\\nline 2'), {
      rejectUnauthorized: true,
      ca: 'line 1\nline 2',
    })
  })

  test('a CA certificate alone enables TLS', ({ assert }) => {
    assert.deepEqual(resolveTlsOptions(undefined, 'certificate'), {
      rejectUnauthorized: true,
      ca: 'certificate',
    })
  })
})
