import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMainAppDesign } from '@saas/config/main-app'
import { loadPageChromePaths } from '@/lib/server/page-chrome'

vi.mock('@saas/config/main-app', () => ({ loadMainAppDesign: vi.fn() }))

const mockLoadDesign = vi.mocked(loadMainAppDesign)

describe('loadPageChromePaths', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('returns the design paths', async () => {
    mockLoadDesign.mockResolvedValue({
      fullPagePaths: ['/app/*'],
      headerlessPaths: ['/login'],
    } as never)

    await expect(loadPageChromePaths()).resolves.toEqual({
      fullPagePaths: ['/app/*'],
      headerlessPaths: ['/login'],
    })
  })

  it('returns empty lists when the design sets neither field', async () => {
    mockLoadDesign.mockResolvedValue({} as never)

    await expect(loadPageChromePaths()).resolves.toEqual({ fullPagePaths: [], headerlessPaths: [] })
    expect(console.error).not.toHaveBeenCalled()
  })

  it('ignores invalid patterns and non-array values with an error', async () => {
    mockLoadDesign.mockResolvedValue({
      fullPagePaths: ['/ok', 'no-slash', '/a/*/b', 3],
      headerlessPaths: '/login',
    } as never)

    await expect(loadPageChromePaths()).resolves.toEqual({ fullPagePaths: ['/ok'], headerlessPaths: [] })
    expect(console.error).toHaveBeenCalledTimes(4)
  })

  it('ignores both fields in safe mode', async () => {
    vi.stubEnv('SAFE_MODE', '1')
    mockLoadDesign.mockResolvedValue({ fullPagePaths: ['/app/*'], headerlessPaths: ['/login'] } as never)

    await expect(loadPageChromePaths()).resolves.toEqual({ fullPagePaths: [], headerlessPaths: [] })
    expect(mockLoadDesign).not.toHaveBeenCalled()
  })

  it('returns empty lists when the design fails to load', async () => {
    mockLoadDesign.mockRejectedValue(new Error('boom'))

    await expect(loadPageChromePaths()).resolves.toEqual({ fullPagePaths: [], headerlessPaths: [] })
  })
})
