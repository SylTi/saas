import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MainAppPublicPage, { generateMetadata } from '@/app/[...path]/page'
import Home, { generateMetadata as generateHomeMetadata } from '@/app/page'

const { loadMainAppDesign, loaders } = vi.hoisted(() => ({
  loadMainAppDesign: vi.fn(),
  loaders: {} as Record<string, () => Promise<unknown>>,
}))
vi.mock('@saas/config/main-app', () => ({ loadMainAppDesign }))
vi.mock('@saas/config/plugins/client', () => ({
  clientPluginLoaders: loaders,
  getMainAppPluginId: () => 'main-app',
}))
vi.mock('@saas/plugins-core', () => ({ registerPluginTranslations: vi.fn() }))
vi.mock('@/lib/i18n/server', () => ({
  getServerI18n: async () => ({ t: (key: string) => key }),
}))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND')
  },
}))

const pages: Record<string, { component: () => React.ReactElement; generateMetadata?: () => object }> = {
  '/': { component: () => <h1>Product landing</h1> },
  '/legal': {
    component: () => <h1>Legal notice</h1>,
    generateMetadata: async () => ({ title: 'Legal notice', openGraph: { title: 'Legal' } }),
  },
  '/dashboard': { component: () => <h1>Shadowed dashboard</h1> },
}

function params(path: string[]): { params: Promise<{ path: string[] }> } {
  return { params: Promise.resolve({ path }) }
}

describe('main-app public pages', () => {
  beforeEach(() => {
    loaders['main-app'] = async () => ({ matchPublicPage: (pathname: string) => pages[pathname] ?? null })
    loadMainAppDesign.mockResolvedValue({ publicPages: ['/', '/legal', '/pricing'] })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('renders a declared page with its metadata', async () => {
    render(await MainAppPublicPage(params(['legal'])))

    expect(screen.getByRole('heading', { name: 'Legal notice' })).toBeInTheDocument()
    await expect(generateMetadata(params(['legal']))).resolves.toEqual({
      title: 'Legal notice',
      openGraph: { title: 'Legal' },
    })
  })

  it.each([
    ['a path the design does not declare', ['dashboard']],
    ['a declared path the plugin has no page for', ['pricing']],
  ])('is not found for %s', async (_name, path) => {
    await expect(MainAppPublicPage(params(path))).rejects.toThrow('NOT_FOUND')
    await expect(generateMetadata(params(path))).resolves.toEqual({})
  })

  it('does not hide a plugin that fails to load', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    loaders['main-app'] = () => Promise.reject(new Error('secret detail'))

    await expect(MainAppPublicPage(params(['legal']))).rejects.toThrow(/^The main-app public page failed to load \[err_/)
  })

  it('serves the main-app home page when the design declares /', async () => {
    render(await Home())

    expect(screen.getByRole('heading', { name: 'Product landing' })).toBeInTheDocument()
    await expect(generateHomeMetadata()).resolves.toEqual({})
  })

  it.each([
    ['the design does not declare /', () => loadMainAppDesign.mockResolvedValue({ publicPages: ['/legal'] })],
    ['safe mode is on', () => vi.stubEnv('SAFE_MODE', 'true')],
  ])('keeps the host home page when %s', async (_name, setUp) => {
    setUp()
    render(await Home())

    expect(screen.getByRole('heading', { name: 'home.title' })).toBeInTheDocument()
    expect(screen.queryByText('Product landing')).not.toBeInTheDocument()
  })
})
