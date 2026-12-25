import { test } from '@japa/runner'
import {
  can,
  canAll,
  getDeniedActions,
  getPermissionsForRole,
  isSensitiveAction,
} from '#services/rbac_service'
import { ACTIONS } from '#constants/permissions'

test.group('RBAC service role lookup', () => {
  test('a role named after an inherited object property has no permissions', ({ assert }) => {
    for (const role of [...Object.getOwnPropertyNames(Object.prototype), 'unknown', '']) {
      assert.isFalse(can(role, ACTIONS.TENANT_READ), role)
      assert.isFalse(canAll(role, [ACTIONS.TENANT_READ]), role)
      assert.deepEqual(getPermissionsForRole(role), [], role)
      assert.deepEqual(getDeniedActions(role, [ACTIONS.TENANT_READ]), [ACTIONS.TENANT_READ], role)
    }
  })

  test('built-in roles keep their permissions', ({ assert }) => {
    assert.isTrue(can('owner', ACTIONS.TENANT_DELETE))
    assert.isFalse(can('admin', ACTIONS.TENANT_DELETE))
    assert.isTrue(can('viewer', ACTIONS.TENANT_READ))
    assert.isTrue(isSensitiveAction(ACTIONS.TENANT_DELETE))
  })

  test('an action that nothing defines is denied, even to the owner', ({ assert }) => {
    assert.isFalse(can('owner', 'undefined-feature:manage'))
    assert.isFalse(isSensitiveAction('undefined-feature:manage'))
  })
})
