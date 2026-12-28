import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CatchAllPage, { generateMetadata } from '@/app/[...path]/page'

const { loadMainAppDesign, loaders, manifests } = vi.hoisted(() => ({
  loadMainAppDesign: vi.fn(),
  loaders: {} as Record<string, () => Promise<unknown>>,
  manifests: {} as Record<string, unknown>,
}))
vi.mock('@saas/config/main-app', () => ({ loadMainAppDesign }))
vi.mock('@saas/config/plugins/client', () => ({
  clientPluginLoaders: loaders,
  getMainAppPluginId: () => 'main-app',
  getRegisteredClientPluginIds: () => Object.keys(manifests),
  loadClientPluginManifest: async (pluginId: string) => manifests[pluginId] ?? null,
}))
vi.mock('@saas/plugins-core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@saas/plugins-core')>()),
  registerPluginTranslations: vi.fn(),
}))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND')
  },
}))

function props(
  path: string[],
  query: Record<string, string | string[]> = {}
): {
  params: Promise<{ path: string[] }>
  searchParams: Promise<Record<string, string | string[]>>
} {
  return { params: Promise.resolve({ path }), searchParams: Promise.resolve(query) }
}

describe('OAuth connect page', () => {
  beforeEach(() => {
    loadMainAppDesign.mockResolvedValue({})
    manifests['main-app'] = { tier: 'main-app' }
    manifests.mcp = { tier: 'C', wellKnown: ['oauth-protected-resource', 'oauth-authorization-server'] }
    loaders['main-app'] = async () => ({ matchPublicPage: () => null })
    loaders.mcp = async () => ({
      OAuthConnectPage: ({ query }: { query: Record<string, string> }) => (
        <h1>Connect {JSON.stringify(query)}</h1>
      ),
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete manifests.mcp
  })

  it('renders the page of the OAuth plugin at /oauth/authorize with the request', async () => {
    render(
      await CatchAllPage(
        props(['oauth', 'authorize'], { client_id: 'abc', scope: ['notes:read', 'ignored'] })
      )
    )

    expect(
      screen.getByRole('heading', { name: 'Connect {"client_id":"abc","scope":"notes:read"}' })
    ).toBeInTheDocument()
    await expect(generateMetadata(props(['oauth', 'authorize']))).resolves.toEqual({
      robots: { index: false, follow: false },
    })
  })

  it('serves it at the oauthConnectPath of the design instead', async () => {
    loadMainAppDesign.mockResolvedValue({ oauthConnectPath: '/connect' })

    render(await CatchAllPage(props(['connect'])))

    expect(screen.getByRole('heading', { name: 'Connect {}' })).toBeInTheDocument()
    await expect(CatchAllPage(props(['oauth', 'authorize']))).rejects.toThrow('NOT_FOUND')
  })

  it('ignores an oauthConnectPath inside the host routes', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    loadMainAppDesign.mockResolvedValue({ oauthConnectPath: '/dashboard/connect' })

    render(await CatchAllPage(props(['oauth', 'authorize'])))

    expect(screen.getByRole('heading', { name: 'Connect {}' })).toBeInTheDocument()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Ignoring oauthConnectPath'))
  })

  it('renders the page of a main-app that runs the OAuth server', async () => {
    delete manifests.mcp
    manifests['main-app'] = { tier: 'main-app', wellKnown: ['oauth-authorization-server'] }
    loaders['main-app'] = async () => ({
      matchPublicPage: () => null,
      OAuthConnectPage: () => <h1>Main app connect</h1>,
    })

    render(await CatchAllPage(props(['oauth', 'authorize'])))

    expect(screen.getByRole('heading', { name: 'Main app connect' })).toBeInTheDocument()
  })

  it('ignores a Tier B plugin that declares the OAuth server document', async () => {
    manifests.mcp = { tier: 'B', wellKnown: ['oauth-authorization-server'] }

    await expect(CatchAllPage(props(['oauth', 'authorize']))).rejects.toThrow('NOT_FOUND')
  })

  it('is not found without a plugin that runs the OAuth server', async () => {
    delete manifests.mcp

    await expect(CatchAllPage(props(['oauth', 'authorize']))).rejects.toThrow('NOT_FOUND')
  })
})
