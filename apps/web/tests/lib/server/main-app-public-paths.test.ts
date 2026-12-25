import { readdirSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  HOST_ROOT_SEGMENTS,
  getMainAppPublicPaths,
  isAllowedPublicPagePath,
} from '@/lib/server/main-app-public-paths'

const { loadMainAppDesign } = vi.hoisted(() => ({ loadMainAppDesign: vi.fn() }))
vi.mock('@saas/config/main-app', () => ({ loadMainAppDesign }))

/** First segments of the routes under app/, looking through route groups such as (auth) */
function appRootSegments(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('['))
    .flatMap((entry) =>
      entry.name.startsWith('(') ? appRootSegments(path.join(dir, entry.name)) : [entry.name]
    )
}

describe('main-app public page paths', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    loadMainAppDesign.mockReset()
  })

  it.each(['/', '/pricing', '/legal/terms', '/release-notes-2026'])('allows %s', (pagePath) => {
    expect(isAllowedPublicPagePath(pagePath)).toBe(true)
  })

  it.each([
    ['a host route', '/dashboard'],
    ['a page under a host route', '/login/help'],
    ['a plugin route', '/apps/notes'],
    ['the public plugin prefix', '/p'],
    ['an API path', '/api/v1/users'],
    ['a redirected path', '/support'],
    ['a relative path', 'pricing'],
    ['a trailing slash', '/pricing/'],
    ['an empty segment', '//evil.com'],
    ['a dot segment', '/legal/../dashboard'],
    ['a file name', '/robots.txt'],
    ['uppercase letters', '/Pricing'],
    ['a query string', '/pricing?plan=pro'],
    ['an encoded character', '/pri%63ing'],
    ['a dynamic segment', '/blog/[slug]'],
    ['a non-string', 42],
  ])('rejects %s', (_name, pagePath) => {
    expect(isAllowedPublicPagePath(pagePath)).toBe(false)
  })

  it('reserves every route of the host', () => {
    const appDir = path.resolve(__dirname, '../../../app')
    expect(HOST_ROOT_SEGMENTS).toEqual(expect.arrayContaining(appRootSegments(appDir)))
  })

  it('keeps the declared paths that are allowed and reports the others', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    loadMainAppDesign.mockResolvedValue({ publicPages: ['/', '/legal', '/dashboard', '/Legal'] })

    await expect(getMainAppPublicPaths()).resolves.toEqual(['/', '/legal'])
    expect(log).toHaveBeenCalledTimes(2)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"/dashboard"'))
  })

  it.each([
    ['declares none', { publicPages: undefined }],
    ['declares a non-array', { publicPages: '/legal' }],
  ])('has no path when the design %s', async (_name, design) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    loadMainAppDesign.mockResolvedValue(design)

    await expect(getMainAppPublicPaths()).resolves.toEqual([])
  })

  it('has no path when the design fails to load', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    loadMainAppDesign.mockRejectedValue(new Error('broken design'))

    await expect(getMainAppPublicPaths()).resolves.toEqual([])
    expect(log).toHaveBeenCalled()
  })

  it('has no path in safe mode', async () => {
    vi.stubEnv('SAFE_MODE', '1')
    loadMainAppDesign.mockResolvedValue({ publicPages: ['/legal'] })

    await expect(getMainAppPublicPaths()).resolves.toEqual([])
    expect(loadMainAppDesign).not.toHaveBeenCalled()
  })
})
