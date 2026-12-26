import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { NextRequest } from 'next/server'
import { proxy } from '@/proxy'

const { loadMainAppDesign } = vi.hoisted(() => ({ loadMainAppDesign: vi.fn() }))
vi.mock('@saas/config/main-app', () => ({ loadMainAppDesign }))

type TestCookie = { name: string; value: string }

function createRequest(
  path: string,
  options?: {
    search?: string
    cookies?: TestCookie[]
  }
): NextRequest {
  const search = options?.search ?? ''
  const cookies = options?.cookies ?? []
  const url = `http://localhost:3000${path}${search}`

  return {
    url,
    nextUrl: new URL(url),
    cookies: {
      getAll: () => cookies,
    },
  } as unknown as NextRequest
}

describe('proxy auth verification', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    vi.clearAllMocks()
    global.fetch = vi.fn()
    loadMainAppDesign.mockResolvedValue({})
  })

  afterEach(() => {
    global.fetch = originalFetch
    vi.unstubAllEnvs()
  })

  it('redirects unauthenticated protected routes to login', async () => {
    const request = createRequest('/dashboard')

    const response = await proxy(request)

    expect(response.status).toBeGreaterThanOrEqual(300)
    expect(response.headers.get('location')).toContain('/login?returnTo=%2Fdashboard')
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it.each(['legacy123456789012345', '83cd2dc4-f0f8-43e9-9977-447f5b0d7b91'])(
    'verifies and forwards session %s through /auth/me',
    async (sessionId) => {
      vi.mocked(global.fetch).mockResolvedValue(
        new Response(JSON.stringify({ data: { role: 'user' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      )

      const request = createRequest('/dashboard', {
        cookies: [
          { name: 'adonis-session', value: 'session-id' },
          { name: sessionId, value: 'encrypted-data' },
          { name: '_ga', value: 'analytics' },
        ],
      })

      const response = await proxy(request)

      expect(response.status).toBe(200)
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/auth/me'),
        expect.objectContaining({
          headers: expect.objectContaining({
            Cookie: `adonis-session=session-id; ${sessionId}=encrypted-data`,
          }),
        })
      )
    }
  )

  it('redirects non-admin users away from admin routes', async () => {
    vi.mocked(global.fetch).mockResolvedValue(
      new Response(JSON.stringify({ data: { role: 'user' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    )

    const request = createRequest('/admin', {
      cookies: [{ name: 'adonis-session', value: 'session-id' }],
    })

    const response = await proxy(request)

    expect(response.status).toBeGreaterThanOrEqual(300)
    expect(response.headers.get('location')).toContain('/dashboard')
  })

  it('redirects non-admin users to the home path of the design', async () => {
    loadMainAppDesign.mockResolvedValue({ homePath: '/app' })
    vi.mocked(global.fetch).mockResolvedValue(
      new Response(JSON.stringify({ data: { role: 'user' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    )

    const response = await proxy(
      createRequest('/admin/users', { cookies: [{ name: 'adonis-session', value: 'session-id' }] })
    )

    expect(new URL(response.headers.get('location')!).pathname).toBe('/app')
  })

  it('allows admin routes for admin users', async () => {
    vi.mocked(global.fetch).mockResolvedValue(
      new Response(JSON.stringify({ data: { role: 'admin' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    )

    const request = createRequest('/admin', {
      cookies: [{ name: 'adonis-session', value: 'session-id' }],
    })

    const response = await proxy(request)

    expect(response.status).toBe(200)
  })

  it('fails closed in production when API_URL origin is untrusted', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('API_URL', 'https://untrusted.example.com')

    const request = createRequest('/dashboard', {
      cookies: [{ name: 'adonis-session', value: 'session-id' }],
    })

    const response = await proxy(request)

    expect(response.status).toBeGreaterThanOrEqual(300)
    expect(response.headers.get('location')).toContain('/login?returnTo=%2Fdashboard')
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('redirects to login when the API answers 401', async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response('{}', { status: 401 }))

    const response = await proxy(
      createRequest('/dashboard', { cookies: [{ name: 'adonis-session', value: 'expired' }] })
    )

    expect(response.headers.get('location')).toContain('/login?returnTo=%2Fdashboard')
  })

  it.each([
    ['rate limiting', () => Promise.resolve(new Response('{}', { status: 429 }))],
    ['a server error', () => Promise.resolve(new Response('<html></html>', { status: 502 }))],
    ['a network failure', () => Promise.reject(new Error('ECONNREFUSED'))],
    ['a malformed answer', () => Promise.resolve(new Response('{"data":{}}', { status: 200 }))],
  ])('returns 503 without redirecting on %s', async (_name, answer) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(global.fetch).mockImplementation(answer)

    const response = await proxy(
      createRequest('/admin', { cookies: [{ name: 'adonis-session', value: 'session-id' }] })
    )

    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBe('5')
    expect(response.headers.get('location')).toBeNull()
  })

  it.each([
    ['/auth/callback', '?error=access_denied'],
    ['/p/apps/forms/abc', ''],
  ])('serves %s to visitors without a session', async (path, search) => {
    const response = await proxy(createRequest(path, { search }))

    expect(response.status).toBe(200)
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('does not treat other paths starting with p as public', async () => {
    const response = await proxy(createRequest('/profile'))

    expect(response.headers.get('location')).toContain('/login?returnTo=%2Fprofile')
  })

  it('serves the public pages of the main-app design to visitors without a session', async () => {
    loadMainAppDesign.mockResolvedValue({ publicPages: ['/legal'] })

    const response = await proxy(createRequest('/legal'))

    expect(response.status).toBe(200)
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['a path below a public page', '/legal/archive', ['/legal']],
    ['a host route declared public', '/dashboard', ['/dashboard']],
  ])('requires a session for %s', async (_name, path, publicPages) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    loadMainAppDesign.mockResolvedValue({ publicPages })

    const response = await proxy(createRequest(path))

    expect(response.headers.get('location')).toContain(`/login?returnTo=${encodeURIComponent(path)}`)
  })
})
