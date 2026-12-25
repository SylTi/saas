import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { buildNavigationServerSide } from '@/lib/nav/actions'
import { verifySession, verifyUserFromApi } from '@/lib/server/auth'
import { cookies } from 'next/headers'

vi.mock('@saas/config/main-app', () => ({ loadMainAppDesign: vi.fn() }))

vi.mock('next/headers', () => ({
  cookies: vi.fn(),
}))

describe('verifyUserFromApi essentials', () => {
  const mockCookies = vi.mocked(cookies)
  const originalFetch = global.fetch

  beforeEach(() => {
    vi.clearAllMocks()
    global.fetch = vi.fn()
  })

  afterEach(() => {
    global.fetch = originalFetch
  })

  it('returns null when no auth cookie exists', async () => {
    mockCookies.mockResolvedValue({ getAll: () => [{ name: '_ga', value: 'analytics' }] } as never)

    const result = await verifyUserFromApi()

    expect(result).toBeNull()
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it.each(['legacy123456789012345', '83cd2dc4-f0f8-43e9-9977-447f5b0d7b91'])(
    'forwards only auth cookies for session %s',
    async (sessionId) => {
      mockCookies.mockResolvedValue({
        getAll: () => [
          { name: 'adonis-session', value: 's1' },
          { name: 'user-info', value: 'u1' },
          { name: sessionId, value: 'encrypted-data' },
          { name: '_ga', value: 'ignored' },
        ],
      } as never)

      vi.mocked(global.fetch).mockResolvedValue({
        ok: true,
        json: async () => ({ data: { id: 1, email: 'test@example.com', role: 'user' } }),
      } as Response)

      const result = await verifyUserFromApi()

      expect(result).toMatchObject({ id: 1, email: 'test@example.com' })
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/auth/me'),
        expect.objectContaining({
          headers: expect.objectContaining({
            Cookie: `adonis-session=s1; user-info=u1; ${sessionId}=encrypted-data`,
          }),
        })
      )
    }
  )

  it.each(['legacy123456789012345', '83cd2dc4-f0f8-43e9-9977-447f5b0d7b91'])(
    'forwards the data cookie for navigation session %s',
    async (sessionId) => {
      mockCookies.mockResolvedValue({
        getAll: () => [
          { name: 'adonis-session', value: 's1' },
          { name: sessionId, value: 'encrypted-data' },
          { name: '_ga', value: 'ignored' },
        ],
      } as never)

      const data = { nav: {}, designId: null, isSafeMode: false }
      vi.mocked(global.fetch).mockResolvedValue(
        new Response(JSON.stringify({ data }), { status: 200 })
      )

      expect(await buildNavigationServerSide()).toEqual(data)
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/navigation/model'),
        expect.objectContaining({
          headers: expect.objectContaining({
            Cookie: `adonis-session=s1; ${sessionId}=encrypted-data`,
          }),
        })
      )
    }
  )

  it('returns null when API responds non-ok', async () => {
    mockCookies.mockResolvedValue({ getAll: () => [{ name: 'session', value: 'bad' }] } as never)
    vi.mocked(global.fetch).mockResolvedValue({ ok: false, status: 401 } as Response)

    const result = await verifyUserFromApi()

    expect(result).toBeNull()
  })

  it('returns null when fetch throws', async () => {
    mockCookies.mockResolvedValue({ getAll: () => [{ name: 'session', value: 'x' }] } as never)
    vi.mocked(global.fetch).mockRejectedValue(new Error('Network error'))

    const result = await verifyUserFromApi()

    expect(result).toBeNull()
  })

  it('reports only a missing cookie or a 401 as signed out', async () => {
    mockCookies.mockResolvedValue({ getAll: () => [] } as never)
    expect(await verifySession()).toEqual({ status: 'unauthenticated' })

    mockCookies.mockResolvedValue({ getAll: () => [{ name: 'session', value: 'x' }] } as never)
    vi.mocked(global.fetch).mockResolvedValue({ ok: false, status: 401 } as Response)
    expect(await verifySession()).toEqual({ status: 'unauthenticated' })

    vi.mocked(global.fetch).mockResolvedValue({ ok: false, status: 502 } as Response)
    expect(await verifySession()).toEqual({ status: 'unavailable' })

    vi.mocked(global.fetch).mockRejectedValue(new Error('Network error'))
    expect(await verifySession()).toEqual({ status: 'unavailable' })
  })
})
