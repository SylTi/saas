import { afterEach, describe, expect, it, vi } from 'vitest'
import { isValidHomePath } from '@/lib/home-path'
import { getHomePath } from '@/lib/server/home-path'

const { loadMainAppDesign } = vi.hoisted(() => ({ loadMainAppDesign: vi.fn() }))
vi.mock('@saas/config/main-app', () => ({ loadMainAppDesign }))

describe('home path', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    loadMainAppDesign.mockReset()
  })

  it.each(['/dashboard', '/app', '/app/library', '/', '/app?tab=recent', '/apps/notes'])(
    'accepts %s',
    (path) => {
      expect(isValidHomePath(path)).toBe(true)
    }
  )

  it.each([
    ['an empty string', ''],
    ['a relative path', 'app'],
    ['another origin', 'https://evil.example'],
    ['a protocol-relative URL', '//evil.example'],
    ['a backslash', '/\\evil.example'],
    ['a control character', '/\t/evil.example'],
    ['the login page', '/login'],
    ['an OAuth page', '/auth/callback'],
    ['an admin page', '/admin'],
    ['an admin page behind a dot segment', '/app/../admin/users'],
    ['a non-string', 42],
  ])('rejects %s', (_name, path) => {
    expect(isValidHomePath(path)).toBe(false)
  })

  it('uses the homePath of the main-app design', async () => {
    loadMainAppDesign.mockResolvedValue({ homePath: '/app' })
    await expect(getHomePath()).resolves.toBe('/app')
  })

  it('defaults to the dashboard when the design declares none', async () => {
    loadMainAppDesign.mockResolvedValue({})
    await expect(getHomePath()).resolves.toBe('/dashboard')
  })

  it('reports and ignores an unsafe homePath', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    loadMainAppDesign.mockResolvedValue({ homePath: 'https://evil.example' })

    await expect(getHomePath()).resolves.toBe('/dashboard')
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"https://evil.example"'))
  })

  it('defaults to the dashboard when the design fails to load', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    loadMainAppDesign.mockRejectedValue(new Error('broken design'))
    await expect(getHomePath()).resolves.toBe('/dashboard')
  })

  it('ignores the design in safe mode', async () => {
    vi.stubEnv('SAFE_MODE', 'true')
    loadMainAppDesign.mockResolvedValue({ homePath: '/app' })

    await expect(getHomePath()).resolves.toBe('/dashboard')
    expect(loadMainAppDesign).not.toHaveBeenCalled()
  })
})
