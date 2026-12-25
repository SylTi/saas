import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER } from 'next/constants'
import { unstable_getResponseFromNextConfig as getResponse } from 'next/experimental/testing/server'
import config from '@/next.config'

describe('next config', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('API_URL', 'https://app.example.com')
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://app.example.com')
    vi.stubEnv('TRUST_UNLISTED_API_ORIGINS', 'true')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it.each([undefined, '', 'app.example.com'])('stops the build when the public API URL is %j', (value) => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', value)
    expect(() => config(PHASE_PRODUCTION_BUILD)).toThrow('NEXT_PUBLIC_API_URL must be set')
  })

  it('warns when a build points browsers at the local machine', () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://localhost:3333')
    config(PHASE_PRODUCTION_BUILD)
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('only works in a browser on this machine'))
  })

  it('stops the production server when API_URL is missing', () => {
    vi.stubEnv('API_URL', undefined)
    expect(() => config(PHASE_PRODUCTION_SERVER)).toThrow('API_URL environment variable is required')
  })

  it('needs no configuration in development', () => {
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('API_URL', undefined)
    vi.stubEnv('NEXT_PUBLIC_API_URL', undefined)
    expect(() => config(PHASE_DEVELOPMENT_SERVER)).not.toThrow()
  })

  it.each(['/', '/login', '/profile', '/apps/notes'])('protects %s and forbids framing', async (path) => {
    const { headers } = await getResponse({ url: `https://app.example.com${path}`, nextConfig: config })
    const csp = headers.get('content-security-policy')

    expect(csp).toContain("connect-src 'self' https://app.example.com;")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("base-uri 'self'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).not.toContain('unsafe-eval')
    expect(headers.get('x-frame-options')).toBe('DENY')
    expect(headers.get('x-content-type-options')).toBe('nosniff')
    expect(headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
    expect(headers.get('strict-transport-security')).toBe('max-age=15552000')
  })

  it('lets other sites embed public plugin pages', async () => {
    const { headers } = await getResponse({ url: 'https://app.example.com/p/apps/forms/abc', nextConfig: config })

    expect(headers.get('content-security-policy')).toContain("object-src 'none'")
    expect(headers.get('content-security-policy')).not.toContain('frame-ancestors')
    expect(headers.get('x-frame-options')).toBeNull()
  })
})
