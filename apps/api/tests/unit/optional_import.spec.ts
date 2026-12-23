import { test } from '@japa/runner'
import { importOptional } from '#utils/optional_import'

function moduleNotFound(message: string): Error {
  return Object.assign(new Error(message), { code: 'ERR_MODULE_NOT_FOUND' })
}

test.group('importOptional', () => {
  test('returns null when the module is not installed', async ({ assert }) => {
    const result = await importOptional(
      // @ts-ignore - The module does not exist on purpose
      () => import('#services/module_that_does_not_exist'),
      'services/module_that_does_not_exist'
    )

    assert.isNull(result)
  })

  test('returns the installed module', async ({ assert }) => {
    const module = { value: 1 }

    assert.strictEqual(await importOptional(async () => module, 'services/foo'), module)
  })

  test('throws when an installed module misses one of its own dependencies', async ({ assert }) => {
    const error = moduleNotFound(
      "Cannot find module '/app/services/bar.js' imported from /app/services/foo.js"
    )

    await assert.rejects(
      () => importOptional(() => Promise.reject(error), 'services/foo'),
      error.message
    )
  })

  test('throws when an installed module fails to initialize', async ({ assert }) => {
    await assert.rejects(
      () => importOptional(() => Promise.reject(new Error('invalid config')), 'services/foo'),
      'invalid config'
    )
  })
})
