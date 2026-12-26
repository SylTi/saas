import { afterEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { BASE_LOCALE, getActiveLocale, setActiveLocale, setDefaultLocale } from '@saas/plugins-core'
import { I18nProvider, useI18n } from '@/contexts/i18n-context'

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
