import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PublicPluginPage from '@/app/p/apps/[pluginId]/[[...path]]/page'

const { loaders, registerPluginTranslations } = vi.hoisted(() => ({
  loaders: {} as Record<string, () => Promise<unknown>>,
  registerPluginTranslations: vi.fn(),
}))
vi.mock('@saas/config/plugins/client', () => ({
  clientPluginLoaders: loaders,
  loadClientPluginManifest: async (id: string) => (id === 'unknown' ? null : {}),
  hasClientEntrypoint: (id: string) => id !== 'api-only',
}))
vi.mock('@saas/plugins-core', () => ({
  registerPluginTranslations,
  setPluginTranslationOverrides: vi.fn(),
}))
vi.mock('@/lib/i18n/server', () => ({
  getPluginTranslationOverrides: async () => undefined,
  getServerI18n: async () => ({
    t: (key: string, values?: { id: string }) => (values ? `${key}:${values.id}` : key),
  }),
}))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND')
  },
}))

async function open(pluginId: string, path?: string[]): Promise<void> {
  render(await PublicPluginPage({ params: Promise.resolve({ pluginId, path }) }))
}

describe('public plugin page', () => {
  beforeEach(() => {
    registerPluginTranslations.mockReset()
    loaders.notes = async () => ({
      translations: { en: {} },
      publicPage: ({ path }: { path: string }) => <p>Notes at {path}</p>,
    })
    loaders.private = async () => ({ default: () => null })
    loaders.broken = () => Promise.reject(new Error('secret detail'))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it.each([
    [['shared', 'abc'], '/shared/abc'],
    [undefined, '/'],
  ])('renders the public page of a plugin at %s', async (path, shown) => {
    await open('notes', path)
    expect(screen.getByText(`Notes at ${shown}`)).toBeInTheDocument()
    expect(registerPluginTranslations).toHaveBeenCalledWith('notes', { en: {} })
  })

  it.each(['unknown', 'api-only', 'private'])('is not found for the plugin "%s"', async (pluginId) => {
    await expect(open(pluginId)).rejects.toThrow('NOT_FOUND')
  })

  it('shows only the ID of a load failure', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await open('broken')
    const [, errorId] = screen.getByText(/^plugin\.errorId:/).textContent!.split(':')
    expect(log).toHaveBeenCalledWith(
      `[PublicPluginPage] Failed to load plugin "broken" [${errorId}]:`,
      expect.any(Error)
    )
    expect(screen.queryByText(/secret detail/)).not.toBeInTheDocument()
  })

  it.each(['1', 'true'])('loads no plugin in safe mode (%s)', async (value) => {
    vi.stubEnv('SAFE_MODE', value)
    await open('notes')
    expect(screen.getByText('plugin.safeModeTitle')).toBeInTheDocument()
    expect(screen.queryByText(/Notes at/)).not.toBeInTheDocument()
  })
})
