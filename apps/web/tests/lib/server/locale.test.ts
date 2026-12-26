import { beforeEach, expect, it, vi } from 'vitest'
import { BASE_LOCALE, resolveDesignDefaultLocale, setDefaultLocale } from '@saas/plugins-core'
import { getAppDefaultLocale, getServerLocale } from '@/lib/i18n/server'

const { request, design } = vi.hoisted(() => ({
  request: { cookie: undefined as string | undefined, acceptLanguage: null as string | null },
  design: { defaultLocale: undefined as string | undefined },
}))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === 'saas-locale' && request.cookie !== undefined ? { value: request.cookie } : undefined,
  }),
  headers: async () => ({ get: () => request.acceptLanguage }),
}))
// Same contract as the real loader: loading the design applies its default locale.
vi.mock('@saas/config/main-app', () => ({
  loadMainAppDesign: async () => {
    setDefaultLocale(resolveDesignDefaultLocale(design))
    return design
  },
}))

beforeEach(() => {
  request.cookie = undefined
  request.acceptLanguage = null
  design.defaultLocale = undefined
  setDefaultLocale(BASE_LOCALE)
})

it.each([
  [' FR ', 'de', undefined, 'fr'],
  ['', 'de', undefined, 'en'],
  [undefined, 'fr-CA;q=0.9, en', undefined, 'en'],
  [undefined, 'fr-CA, en;q=0.9', undefined, 'fr'],
  [undefined, ' , ', undefined, 'en'],
  [undefined, null, undefined, 'en'],
  [undefined, null, 'fr', 'fr'],
  [undefined, 'de', 'fr', 'fr'],
  [undefined, 'en-US', 'fr', 'en'],
  ['en', 'fr', 'fr', 'en'],
])('cookie %j, Accept-Language %j and design default %j give %s', async (cookie, acceptLanguage, defaultLocale, expected) => {
  request.cookie = cookie
  request.acceptLanguage = acceptLanguage
  design.defaultLocale = defaultLocale
  await expect(getServerLocale()).resolves.toBe(expected)
})

it('keeps the base default locale when the design default locale is invalid', async () => {
  design.defaultLocale = 'de'
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  await expect(getAppDefaultLocale()).resolves.toBe('en')
  expect(consoleError).toHaveBeenCalled()
  consoleError.mockRestore()
})
