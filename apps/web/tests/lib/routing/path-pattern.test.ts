import { describe, expect, it } from 'vitest'
import { isValidPathPattern, matchesPathPattern } from '@/lib/routing/path-pattern'

describe('isValidPathPattern', () => {
  it.each(['/', '/pricing', '/app/*', '/*', '/a-b/c_d'])('accepts %s', (pattern) => {
    expect(isValidPathPattern(pattern)).toBe(true)
  })

  it.each(['', 'pricing', '*', '/app*', '/a/*/b', '/a?b', '/a#b', '/a b', '/pricing/', '/app//*', 42, null, undefined])(
    'rejects %s',
    (pattern) => {
      expect(isValidPathPattern(pattern)).toBe(false)
    }
  )
})

describe('matchesPathPattern', () => {
  it('matches an exact path only', () => {
    expect(matchesPathPattern('/pricing', ['/pricing'])).toBe(true)
    expect(matchesPathPattern('/pricing/team', ['/pricing'])).toBe(false)
    expect(matchesPathPattern('/pricings', ['/pricing'])).toBe(false)
  })

  it('matches a subtree and its root', () => {
    expect(matchesPathPattern('/app', ['/app/*'])).toBe(true)
    expect(matchesPathPattern('/app/a/b', ['/app/*'])).toBe(true)
    expect(matchesPathPattern('/apps', ['/app/*'])).toBe(false)
  })

  it('matches every path with /*', () => {
    expect(matchesPathPattern('/', ['/*'])).toBe(true)
    expect(matchesPathPattern('/x/y', ['/*'])).toBe(true)
  })

  it('matches nothing with no patterns', () => {
    expect(matchesPathPattern('/', [])).toBe(false)
  })
})
