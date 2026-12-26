import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  adminTenantsApi,
  adminUsersApi,
  api,
  ApiError,
  authTokensApi,
  billingApi,
  invitationsApi,
  logoutEverywhere,
  setDisplayedAccount,
  setTenantId,
  tenantsApi,
} from '@/lib/api'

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
    setDisplayedAccount(null)
  })

  it('names the displayed account and workspace even after another tab changed them', async () => {
    setDisplayedAccount({ userId: 3, tenantId: 7 })
    setTenantId(8)
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ data: {} }) })

    await api.get('/api/v1/tenants/7')
    await api.get('/api/v1/auth-tokens?pluginId=notes')

    const base = 'http://localhost:3333/api/v1'
    const shown = expect.objectContaining({ headers: expect.objectContaining({ 'X-Tenant-ID': '7' }) })
    expect(mockFetch).toHaveBeenCalledWith(`${base}/tenants/7?expectedUserId=3`, shown)
    expect(mockFetch).toHaveBeenCalledWith(`${base}/auth-tokens?pluginId=notes&expectedUserId=3`, shown)
  })

  it('lets the session check learn that the account changed', async () => {
    setDisplayedAccount({ userId: 3, tenantId: 7 })
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ data: {} }) })

    await api.get('/api/v1/auth/me')

    expect(mockFetch).toHaveBeenCalledWith('http://localhost:3333/api/v1/auth/me', expect.anything())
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

  it('PUT includes XSRF header and body', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ data: { id: 1 } }) })

    await expect(api.put('/api/v1/tenants/1', { name: 'New' })).resolves.toEqual({ data: { id: 1 } })

    expect(mockFetch).toHaveBeenCalledWith('http://localhost:3333/api/v1/tenants/1', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-XSRF-TOKEN': 'test-xsrf',
      },
      credentials: 'include',
      body: JSON.stringify({ name: 'New' }),
    })
  })

  it('GET sends no XSRF token', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ data: [] }) })

    await api.get('/api/v1/tenants')

    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(mockFetch.mock.calls[0][1].headers).not.toHaveProperty('X-XSRF-TOKEN')
  })

  it('reads a missing list as empty and refuses a missing object', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({}) })

    await expect(tenantsApi.list()).resolves.toEqual([])
    await expect(tenantsApi.get(1)).rejects.toThrow('Failed to get tenant')
  })

  it.each([
    [{ pluginId: 'a&b' }, 'pluginId=a%26b'],
    [{ pluginId: 'notes', kind: 'mcp' }, 'pluginId=notes&kind=mcp'],
  ])('names the plugin and kind of auth tokens in the query', async (params, query) => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ data: [] }) })

    await authTokensApi.list(params)
    await authTokensApi.revoke('t1', params)

    const base = 'http://localhost:3333/api/v1/auth-tokens'
    expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([`${base}?${query}`, `${base}/t1?${query}`])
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

  it.each([
    ['users', adminUsersApi],
    ['tenants', adminTenantsApi],
  ])('lists one page of %s with its position in the list', async (path, client) => {
    const page = { data: [{ id: 1 }], meta: { total: 21, perPage: 20, currentPage: 2, lastPage: 2 } }
    mockFetch.mockResolvedValue({ ok: true, json: async () => page })

    await expect(client.listPage(2)).resolves.toEqual(page)
    expect(mockFetch.mock.calls[0][0]).toBe(`http://localhost:3333/api/v1/admin/${path}?page=2`)
  })

  it('names the tenant when it validates a discount code', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ data: { valid: true } }) })

    await billingApi.validateDiscountCode('SAVE10', 31, 7)

    expect(mockFetch).toHaveBeenCalledWith(
      'http://localhost:3333/api/v1/billing/validate-discount-code',
      expect.objectContaining({ body: JSON.stringify({ code: 'SAVE10', priceId: 31, tenantId: 7 }) })
    )
  })

  it('signs out everywhere', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ message: 'done' }) })

    await logoutEverywhere()

    expect(mockFetch).toHaveBeenCalledWith(
      'http://localhost:3333/api/v1/auth/logout-all',
      expect.objectContaining({ method: 'POST' })
    )
  })
})
