import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMainAppDesign } from '@saas/config/main-app'
import { getOAuthProviders, narrowOAuthProviders } from '@/lib/server/oauth-providers'

vi.mock('@saas/config/main-app', () => ({ loadMainAppDesign: vi.fn() }))
vi.mock('next/server', () => ({ connection: vi.fn().mockResolvedValue(undefined) }))

describe('narrowOAuthProviders', () => {
  it('keeps every enabled provider when the design sets no list', () => {
    expect(narrowOAuthProviders(['google', 'github'], undefined)).toEqual(['google', 'github'])
  })

  it('keeps the enabled providers that the design allows', () => {
    expect(narrowOAuthProviders(['google', 'github'], ['github'])).toEqual(['github'])
    expect(narrowOAuthProviders(['google'], ['github'])).toEqual([])
    expect(narrowOAuthProviders(['google', 'github'], [])).toEqual([])
  })
})

describe('getOAuthProviders', () => {
  const originalFetch = global.fetch

  function apiAnswers(data: unknown, ok = true): void {
    vi.mocked(global.fetch).mockResolvedValue({ ok, status: ok ? 200 : 500, json: async () => ({ data }) } as Response)
  }

  function designAllows(oauthProviders: Array<'google' | 'github'> | undefined): void {
    vi.mocked(loadMainAppDesign).mockResolvedValue({ oauthProviders } as never)
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    global.fetch = vi.fn()
    designAllows(undefined)
  })

  afterEach(() => {
    global.fetch = originalFetch
    vi.unstubAllEnvs()
    vi.mocked(console.error).mockRestore()
  })

  it('offers the providers that the API enabled', async () => {
    apiAnswers(['github', 'myspace'])

    expect(await getOAuthProviders()).toEqual(['github'])
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/v1\/auth\/oauth\/providers$/),
      expect.objectContaining({ cache: 'no-store' })
    )
  })

  it('narrows them with the design', async () => {
    apiAnswers(['google', 'github'])
    designAllows(['google'])

    expect(await getOAuthProviders()).toEqual(['google'])
  })

  it('ignores the design in safe mode', async () => {
    vi.stubEnv('SAFE_MODE', 'true')
    apiAnswers(['google', 'github'])
    designAllows(['google'])

    expect(await getOAuthProviders()).toEqual(['google', 'github'])
  })

  it('offers every enabled provider when the design cannot load', async () => {
    apiAnswers(['google'])
    vi.mocked(loadMainAppDesign).mockRejectedValue(new Error('broken design'))

    expect(await getOAuthProviders()).toEqual(['google'])
  })

  it('offers nothing when the API cannot answer', async () => {
    apiAnswers(['google'], false)
    expect(await getOAuthProviders()).toEqual([])

    vi.mocked(global.fetch).mockRejectedValue(new TypeError('fetch failed'))
    expect(await getOAuthProviders()).toEqual([])
  })
})
