import { test } from '@japa/runner'
import { findUnsafeTargetReason } from '#utils/local_database'

test.group('findUnsafeTargetReason', () => {
  test('accepts local host {$self}')
    .with(['localhost', '127.0.0.1', '::1'])
    .run(({ assert }, host) => {
      assert.isNull(findUnsafeTargetReason({ host, database: 'saas_dev' }))
    })

  test('refuses host {$self}')
    .with(['your-project.supabase.co', '10.0.0.5', '0.0.0.0', 'localhost.example.com', ''])
    .run(({ assert }, host) => {
      assert.match(
        findUnsafeTargetReason({ host, database: 'saas_test' }, 'saas_test') ?? '',
        /not a local database/
      )
    })

  test('refuses a local database with another name than the required one', ({ assert }) => {
    const target = { host: 'localhost', database: 'saas_dev' }

    assert.match(findUnsafeTargetReason(target, 'saas_test') ?? '', /expected "saas_test"/)
    assert.isNull(findUnsafeTargetReason({ ...target, database: 'saas_test' }, 'saas_test'))
  })
})
