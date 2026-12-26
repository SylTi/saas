import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BASE_LOCALE, getActiveLocale, setActiveLocale, setDefaultLocale } from '@saas/plugins-core'
import { I18nProvider, useI18n } from '@/contexts/i18n-context'

let release: () => void = () => {}
const loaded = new Promise<void>((resolve) => {
  release = resolve
})

vi.mock('@saas/config/plugins/client', () => ({
  clientPluginLoaders: {
    late: async () => {
      await loaded
      return { translations: { en: { title: 'Late title' } } }
    },
  },
}))

function Probe(): React.ReactElement {
  const { locale, t } = useI18n()
  return <p data-locale={locale}>{t('common.cancel')}</p>
}

afterEach(() => {
  document.cookie = 'saas-locale=; max-age=0; path=/'
  setDefaultLocale(BASE_LOCALE)
  setActiveLocale(BASE_LOCALE)
})

describe('I18nProvider', () => {
  it('renders the design default locale from the first render', () => {
    const renders: Array<string | null> = []
    // Plugin components read the active locale during render.
    function FirstRender(): null {
      renders.push(getActiveLocale())
      return null
    }

    render(
      <I18nProvider initialLocale="fr" defaultLocale="fr">
        <FirstRender />
        <Probe />
      </I18nProvider>,
    )

    expect(renders[0]).toBe('fr')
    expect(screen.getByText('Annuler')).toHaveAttribute('data-locale', 'fr')
  })

  it('keeps the locale the server resolved instead of detecting another one', () => {
    document.cookie = 'saas-locale=en; path=/'

    render(
      <I18nProvider initialLocale="fr" defaultLocale="en">
        <Probe />
      </I18nProvider>,
    )

    expect(screen.getByText('Annuler')).toHaveAttribute('data-locale', 'fr')
    expect(getActiveLocale()).toBe('fr')
  })

  it('falls back to the app default locale without a server locale', () => {
    setDefaultLocale('fr')

    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    )

    expect(screen.getByText('Annuler')).toHaveAttribute('data-locale', 'fr')
  })
})

describe('useI18n', () => {
  it("keeps a loaded namespace's translator when another catalogue arrives", async () => {
    const skeleton: unknown[] = []
    const late: string[] = []
    function Probe(): null {
      skeleton.push(useI18n().t)
      late.push(useI18n('late').t('title', undefined, 'pending'))
      return null
    }
    render(
      <I18nProvider initialLocale={navigator.language}>
        <Probe />
      </I18nProvider>
    )
    await act(async () => release())
    await waitFor(() => expect(late.at(-1)).toBe('Late title'))
    expect(new Set(skeleton).size).toBe(1)
  })
})
