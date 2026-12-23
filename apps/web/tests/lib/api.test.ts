import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { api, ApiError, billingApi, invitationsApi, setTenantId } from '@/lib/api'

const mockFetch = vi.fn()
const originalFetch = globalThis.fetch

describe('api client essentials', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    globalThis.fetch = mockFetch
    if (typeof document !== 'undefined') {
      document.cookie = 'XSRF-TOKEN=test-xsrf'
    }
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    setTenantId(null)
  })

  it('sends the displayed tenant in the subscription query and the active tenant in the header', async () => {
    setTenantId(7)
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ data: { subscription: null, canManage: false, hasPaymentMethod: false } }),
    })

    await billingApi.getSubscription(7)

    expect(mockFetch).toHaveBeenCalledWith(
      'http://localhost:3333/api/v1/billing/subscription?tenantId=7',
      expect.objectContaining({ headers: expect.objectContaining({ 'X-Tenant-ID': '7' }) })
    )
  })

  it('keeps the displayed tenant in billing requests even if the active cookie changes', async () => {
    setTenantId(8)
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ data: {} }) })
    const request = { tenantId: 7, returnUrl: 'https://example.com/billing' }

    await billingApi.getBalance(7)
    await billingApi.createPortal(request)
    await billingApi.cancelSubscription(7)

    const base = 'http://localhost:3333/api/v1/billing'
    expect(mockFetch).toHaveBeenCalledWith(`${base}/balance?tenantId=7`, expect.objectContaining({
      headers: expect.objectContaining({ 'X-Tenant-ID': '8' }),
    }))
    for (const [path, body] of [['portal', request], ['cancel', { tenantId: 7 }]]) {
      expect(mockFetch).toHaveBeenCalledWith(`${base}/${path}`, expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'X-Tenant-ID': '8' }),
        body: JSON.stringify(body),
      }))
    }
  })

  it('GET sends expected defaults and returns response body', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ data: { ok: true } }),
    })

    const result = await api.get('/api/v1/users')

    expect(result).toEqual({ data: { ok: true } })
    expect(mockFetch).toHaveBeenCalledWith(
      'http://localhost:3333/api/v1/users',
      expect.objectContaining({
        method: 'GET',
        credentials: 'include',
      })
    )
  })

  it('POST includes XSRF header and body', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ data: { created: true } }),
    })

    await api.post('/api/v1/auth/login', { email: 'a@b.com', password: 'password123' })

    expect(mockFetch).toHaveBeenCalledWith(
      'http://localhost:3333/api/v1/auth/login',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'X-XSRF-TOKEN': 'test-xsrf',
        }),
        body: JSON.stringify({ email: 'a@b.com', password: 'password123' }),
      })
    )
  })

  it('throws ApiError and preserves validation payload on non-2xx', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 422,
      json: async () => ({
        error: 'ValidationError',
        message: 'Invalid data',
        errors: [{ field: 'email', message: 'Invalid email', rule: 'email' }],
      }),
    })

    await expect(api.post('/api/v1/auth/register', {})).rejects.toMatchObject({
      statusCode: 422,
      error: 'ValidationError',
      errors: [{ field: 'email', message: 'Invalid email', rule: 'email' }],
    } satisfies Partial<ApiError>)
  })

  it('DELETE calls the target URL with expected method', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ message: 'deleted' }),
    })

    await api.delete('/api/v1/users/1')

    expect(mockFetch).toHaveBeenCalledWith(
      'http://localhost:3333/api/v1/users/1',
      expect.objectContaining({ method: 'DELETE' })
    )
  })

  it('keeps the status code when an error response is not JSON', async () => {
    mockFetch.mockResolvedValue(new Response('<html>Bad Gateway</html>', { status: 502 }))

    await expect(api.get('/api/v1/auth/me')).rejects.toMatchObject({
      name: 'ApiError',
      statusCode: 502,
      message: 'An error occurred',
    })
  })

  it('encodes invitation tokens in every invitation path', async () => {
    mockFetch.mockImplementation(async () => new Response('{"data":{}}', { status: 200 }))

    await invitationsApi.getByToken('../x?y')
    await invitationsApi.accept('../x?y')
    await invitationsApi.decline('../x?y')

    const base = 'http://localhost:3333/api/v1/invitations/..%2Fx%3Fy'
    expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([base, `${base}/accept`, `${base}/decline`])
  })
})
