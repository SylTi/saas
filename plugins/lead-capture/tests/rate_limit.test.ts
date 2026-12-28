import { describe, expect, it } from 'vitest'
import { createRateLimiter } from '../src/server/rate_limit.js'

describe('rate limiter', () => {
  it('counts per address and hour', () => {
    let now = 0
    const limiter = createRateLimiter(() => now)

    expect([1, 2, 3].map(() => limiter.hit('a', 2))).toEqual([true, true, false])
    expect(limiter.hit('b', 2)).toBe(true)

    now = 60 * 60 * 1000
    expect(limiter.hit('a', 2)).toBe(true)
  })

  it('forgets the oldest addresses past 10 000', () => {
    const limiter = createRateLimiter(() => 0)
    expect(limiter.hit('first', 1)).toBe(true)
    expect(limiter.hit('first', 1)).toBe(false)

    for (let index = 0; index < 10_000; index++) limiter.hit(`address-${index}`, 1)

    expect(limiter.hit('first', 1)).toBe(true)
    expect(limiter.hit('address-9999', 1)).toBe(false)
  })
})
