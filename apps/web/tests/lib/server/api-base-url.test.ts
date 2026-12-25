import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getApiBaseUrl } from '@/lib/server/api-base-url'

describe('getApiBaseUrl', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('API_URL', undefined)
    vi.stubEnv('NEXT_PUBLIC_API_URL', undefined)
    vi.stubEnv('TRUST_UNLISTED_API_ORIGINS', undefined)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('returns a trusted origin in production', () => {
    vi.stubEnv('API_URL', 'http://localhost:3333')
    expect(getApiBaseUrl()).toBe('http://localhost:3333')
  })

  it('requires API_URL in production even when the public URL is set', () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://localhost:3333')
    expect(() => getApiBaseUrl()).toThrow('API_URL environment variable is required')
  })

  it('rejects a malformed URL', () => {
    vi.stubEnv('API_URL', 'not a url')
    expect(() => getApiBaseUrl()).toThrow('not a valid URL')
  })

  it('rejects an unlisted origin unless the operator opts in', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubEnv('API_URL', 'https://api.example.com')
    expect(() => getApiBaseUrl()).toThrow('is not trusted')

    vi.stubEnv('TRUST_UNLISTED_API_ORIGINS', 'true')
    expect(getApiBaseUrl()).toBe('https://api.example.com')
  })

  it('needs no configuration in development', () => {
    vi.stubEnv('NODE_ENV', 'development')
    expect(getApiBaseUrl()).toBe('http://localhost:3333')
  })
})
