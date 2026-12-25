import { beforeEach, expect, it, vi } from 'vitest'
import { getServerLocale } from '@/lib/i18n/server'

const { request } = vi.hoisted(() => ({
  request: { cookie: undefined as string | undefined, acceptLanguage: null as string | null },
}))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === 'saas-locale' && request.cookie !== undefined ? { value: request.cookie } : undefined,
  }),
  headers: async () => ({ get: () => request.acceptLanguage }),
}))

beforeEach(() => {
  request.cookie = undefined
  request.acceptLanguage = null
})

it.each([
  [' FR ', 'de', 'fr'],
  ['', 'de', 'de'],
  [undefined, 'fr-CA;q=0.9, en', 'fr-ca'],
  [undefined, ' , ', 'en'],
  [undefined, null, 'en'],
])('cookie %j and Accept-Language %j give %s', async (cookie, acceptLanguage, expected) => {
  request.cookie = cookie
  request.acceptLanguage = acceptLanguage
  await expect(getServerLocale()).resolves.toBe(expected)
})
