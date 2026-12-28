import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  registerPluginTranslations,
  setPluginTranslationOverrides,
  translatePlugin,
  type PluginTranslations,
} from '@saas/plugins-core'
import { I18nProvider } from '@/contexts/i18n-context'

const { loadMainAppDesign } = vi.hoisted(() => ({ loadMainAppDesign: vi.fn() }))
vi.mock('@saas/config/main-app', () => ({ loadMainAppDesign }))

const overrides: Record<string, PluginTranslations> = {
  overridable: { fr: { 'connect.failed': 'La connexion a échoué. Réessaie.' } },
}

function Text(): React.ReactElement {
  return (
    <>
      {`${translatePlugin('overridable', 'connect.failed', { locale: 'fr' })}|${translatePlugin(
        'overridable',
        'connect.deny',
        { locale: 'fr' }
      )}`}
    </>
  )
}

function renderClient(pluginTranslations?: Record<string, PluginTranslations>): string {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="fr" pluginTranslations={pluginTranslations}>
      <Text />
    </I18nProvider>
  )
}

describe('plugin translation overrides', () => {
  beforeEach(() => {
    registerPluginTranslations('overridable', {
      en: { 'connect.failed': 'The connection failed. Try again.', 'connect.deny': 'Deny' },
      fr: { 'connect.failed': 'La connexion a échoué. Réessayez.', 'connect.deny': 'Refuser' },
    })
    loadMainAppDesign.mockResolvedValue({ pluginTranslations: overrides })
  })

  afterEach(() => {
    setPluginTranslationOverrides(undefined)
    vi.unstubAllEnvs()
  })

  it('replace only the overridden keys of a plugin on the client', () => {
    expect(renderClient(overrides)).toBe('La connexion a échoué. Réessaie.|Refuser')
  })

  it('leave the plugin texts alone without overrides', () => {
    expect(renderClient()).toBe('La connexion a échoué. Réessayez.|Refuser')
  })

  it('are read from the design on the server, and ignored in safe mode', async () => {
    const { getPluginTranslationOverrides } = await import('@/lib/i18n/server')
    await expect(getPluginTranslationOverrides()).resolves.toEqual(overrides)

    vi.stubEnv('SAFE_MODE', '1')
    await expect(getPluginTranslationOverrides()).resolves.toBeUndefined()
  })

  it('are none when the design fails to load', async () => {
    loadMainAppDesign.mockRejectedValue(new Error('broken design'))
    const { getPluginTranslationOverrides } = await import('@/lib/i18n/server')
    await expect(getPluginTranslationOverrides()).resolves.toBeUndefined()
  })

  it('ignore the skeleton and the main app, which have their own wording, and say so', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { getMainAppPluginId } = await import('@saas/config/plugins/client')
    loadMainAppDesign.mockResolvedValue({
      pluginTranslations: {
        ...overrides,
        skeleton: { en: { 'user.team': 'Workspace' } },
        [getMainAppPluginId()]: { en: { 'nav.dashboard': 'Home' } },
      },
    })
    const { getPluginTranslationOverrides } = await import('@/lib/i18n/server')

    await expect(getPluginTranslationOverrides()).resolves.toEqual(overrides)
    await expect(getPluginTranslationOverrides()).resolves.toEqual(overrides)
    expect(error).toHaveBeenCalledTimes(2)
    expect(error).toHaveBeenCalledWith(
      '[main-app] Ignoring pluginTranslations["skeleton"]: use skeletonTranslations'
    )
    expect(error).toHaveBeenCalledWith(
      `[main-app] Ignoring pluginTranslations["${getMainAppPluginId()}"]: edit the main app's own translations`
    )
    error.mockRestore()
  })
})
