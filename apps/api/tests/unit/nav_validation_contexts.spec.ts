import { test } from '@japa/runner'
import {
  buildBoundedNavValidationContexts,
  buildNavValidationContexts,
} from '#services/plugins/nav_validation_contexts'

const entitlementSets = Array.from({ length: 50 }, (_, index) => new Set([`cap:${index}`]))

test.group('buildBoundedNavValidationContexts', () => {
  test('returns the full matrix when it fits', ({ assert }) => {
    const options = { tierLevels: [0, 1], entitlementSets }

    const { contexts, fullSize } = buildBoundedNavValidationContexts({
      ...options,
      maxContexts: 5000,
    })

    assert.lengthOf(contexts, buildNavValidationContexts(options).length)
    assert.equal(fullSize, contexts.length)
  })

  test('reduces an oversized matrix without dropping a role or a tier', ({ assert }) => {
    const { contexts, fullSize } = buildBoundedNavValidationContexts({
      tierLevels: [0, 1, 99],
      entitlementSets,
      maxContexts: 100,
    })

    assert.isAbove(fullSize, 100)
    assert.isAtMost(contexts.length, 100)
    assert.sameMembers(
      [...new Set(contexts.map(({ context }) => context.userRole))],
      ['admin', 'user', 'guest']
    )
    assert.sameMembers([...new Set(contexts.map(({ context }) => context.tierLevel))], [0, 1, 99])
  })
})
