import { afterEach, expect, it, vi } from 'vitest'
import { isSafeMode } from '@/lib/server/safe-mode'

afterEach(() => {
  vi.unstubAllEnvs()
})

it.each([
  ['1', true],
  ['true', true],
  ['0', false],
  ['', false],
  [undefined, false],
])('SAFE_MODE=%s gives %s', (value, expected) => {
  vi.stubEnv('SAFE_MODE', value)
  expect(isSafeMode()).toBe(expected)
})
