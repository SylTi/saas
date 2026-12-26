import { fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AuthProvider } from '@/contexts/auth-context'
import { FrameworkAuthSync, FrameworkProvider, usePluginLocale } from '@/contexts/framework-context'
import { I18nProvider } from '@/contexts/i18n-context'

vi.mock('@/lib/auth', () => ({ authApi: { me: vi.fn().mockResolvedValue(null), login: vi.fn(), logout: vi.fn() } }))
vi.mock('@saas/config/plugins/client', () => ({ clientPluginLoaders: {} }))

function PluginText(): React.ReactElement {
  const { locale, setLocale } = usePluginLocale()
  return <button onClick={() => setLocale('de')}>{`plugin locale ${locale}`}</button>
}

function Tree({ children }: { children: ReactNode }): React.ReactElement {
  return (
    <I18nProvider initialLocale="fr">
      <FrameworkProvider>
        <AuthProvider>
          <FrameworkAuthSync>{children}</FrameworkAuthSync>
        </AuthProvider>
      </FrameworkProvider>
    </I18nProvider>
  )
}

describe('FrameworkProvider locale bridge', () => {
  it('gives plugins the initial locale on the server render, before any effect', () => {
    expect(renderToString(<Tree><PluginText /></Tree>)).toContain('plugin locale fr')
  })

  it('follows setLocale and saves the locale cookie', async () => {
    document.cookie = 'saas-locale=fr;path=/'
    render(<Tree><PluginText /></Tree>)
    expect(await screen.findByText('plugin locale fr')).toBeInTheDocument()

    fireEvent.click(screen.getByText('plugin locale fr'))

    expect(screen.getByText('plugin locale de')).toBeInTheDocument()
    expect(document.cookie).toContain('saas-locale=de')
  })
})
