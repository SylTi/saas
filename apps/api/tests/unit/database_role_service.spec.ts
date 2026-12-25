import { test } from '@japa/runner'
import { RlsBypassError, checkDatabaseRole } from '#services/database_role_service'

const RESTRICTED = { name: 'app_user', bypassesRls: false, ownsTables: false }
const BYPASSING = { name: 'postgres', bypassesRls: true, ownsTables: true }

test.group('Database role check', () => {
  test('accepts a role that is subject to RLS', ({ assert }) => {
    assert.isNull(checkDatabaseRole(RESTRICTED, { enforceRls: true }))
    assert.isNull(checkDatabaseRole(RESTRICTED, { enforceRls: false }))
  })

  test('refuses a role that bypasses RLS when enforcement is on', ({ assert }) => {
    assert.throws(() => checkDatabaseRole(BYPASSING, { enforceRls: true }), RlsBypassError)
  })

  test('only warns when enforcement is off', ({ assert }) => {
    const warning = checkDatabaseRole(BYPASSING, { enforceRls: false })

    assert.include(warning, 'bypasses row level security')
  })

  test('warns about a role that owns tables', ({ assert }) => {
    const warning = checkDatabaseRole({ ...RESTRICTED, ownsTables: true }, { enforceRls: true })

    assert.include(warning, 'owns tables')
  })
})
