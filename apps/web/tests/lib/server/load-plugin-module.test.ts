import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadPluginModule } from '@/lib/server/load-plugin-module'

const { loaders, registerPluginTranslations, setPluginTranslationOverrides, overrides } =
  vi.hoisted(() => ({
    loaders: {} as Record<string, () => Promise<unknown>>,
    registerPluginTranslations: vi.fn(),
    setPluginTranslationOverrides: vi.fn(),
    overrides: { notes: { fr: { title: 'Carnet' } } },
  }))
vi.mock('@saas/config/plugins/client', () => ({ clientPluginLoaders: loaders }))
vi.mock('@saas/plugins-core', () => ({ registerPluginTranslations, setPluginTranslationOverrides }))
vi.mock('@/lib/i18n/server', () => ({ getPluginTranslationOverrides: async () => overrides }))

describe('loadPluginModule', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    registerPluginTranslations.mockReset()
    setPluginTranslationOverrides.mockReset()
  })

  it('returns the module and registers its translations with the overrides of the design', async () => {
    const pluginModule = { default: () => null, translations: { en: { title: 'Notes' } } }
    loaders.notes = async () => pluginModule

    await expect(loadPluginModule('notes', 'PluginPage')).resolves.toEqual({
      status: 'loaded',
      module: pluginModule,
    })
    expect(registerPluginTranslations).toHaveBeenCalledWith('notes', pluginModule.translations)
    expect(setPluginTranslationOverrides).toHaveBeenCalledWith(overrides)
    expect(setPluginTranslationOverrides.mock.invocationCallOrder[0]).toBeLessThan(
      registerPluginTranslations.mock.invocationCallOrder[0]
    )
  })

  it('loads a plugin without translations', async () => {
    loaders.plain = async () => ({})

    await expect(loadPluginModule('plain', 'PluginPage')).resolves.toEqual({ status: 'loaded', module: {} })
    expect(registerPluginTranslations).not.toHaveBeenCalled()
  })

  it('names the plugin that has no loader', async () => {
    await expect(loadPluginModule('gone', 'PluginPage')).resolves.toEqual({
      status: 'error',
      errorId: 'err_no_loader_gone',
    })
  })

  it('logs a failure under the ID it returns', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('secret detail')
    loaders.broken = () => Promise.reject(failure)

    const result = await loadPluginModule('broken', 'PublicPluginPage')

    expect(result).toEqual({ status: 'error', errorId: expect.stringMatching(/^err_[0-9a-f-]{12}$/) })
    const { errorId } = result as { errorId: string }
    expect(log).toHaveBeenCalledWith(
      `[PublicPluginPage] Failed to load plugin "broken" [${errorId}]:`,
      failure
    )
  })
})
