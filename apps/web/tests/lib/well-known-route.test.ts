import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '@/app/.well-known/[...path]/route'

vi.mock('@saas/config/plugins/client', () => ({
  getRegisteredClientPluginIds: () => ['notes', 'mcp'],
  loadClientPluginManifest: async (pluginId: string) =>
    pluginId === 'mcp'
      ? { tier: 'C', wellKnown: ['oauth-protected-resource'] }
      : { tier: 'B', wellKnown: ['security.txt'] },
}))

function get(...path: string[]): Promise<Response> {
  return GET(new Request('http://localhost:3000/'), { params: Promise.resolve({ path }) })
}

describe('/.well-known forwarder', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://localhost:3333')
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockResolvedValue(
      new Response('{"resource":"x"}', {
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'max-age=60' },
      })
    )
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    fetchMock.mockReset()
  })

  it('forwards a name that a Tier C plugin declares, with the path below it', async () => {
    const response = await get('oauth-protected-resource', 'api', 'v1', 'apps', 'mcp', 'mcp')

    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:3333/.well-known/oauth-protected-resource/api/v1/apps/mcp/mcp',
      expect.objectContaining({ redirect: 'manual' })
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('max-age=60')
    expect(await response.text()).toBe('{"resource":"x"}')
  })

  it('answers 404 for a name no Tier C plugin declares, without calling the API', async () => {
    expect((await get('security.txt')).status).toBe(404)
    expect((await get('openid-configuration')).status).toBe(404)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('answers 502 when the API does not answer', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    vi.spyOn(console, 'error').mockImplementation(() => {})

    expect((await get('oauth-protected-resource')).status).toBe(502)
  })
})
