import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { setActiveLocale } from '@saas/plugins-core'
import { I18nProvider, useLocale } from '@/contexts/i18n-context'

vi.mock('@saas/config/plugins/client', () => ({ clientPluginLoaders: {} }))

function wrapper({ children }: { children: ReactNode }): React.ReactElement {
  return <I18nProvider initialLocale="en">{children}</I18nProvider>
}

describe('I18nProvider locale persistence', () => {
  it('saves a locale a plugin sets with setActiveLocale, and not the detected one', async () => {
    const { result } = renderHook(() => useLocale(), { wrapper })
    await waitFor(() => expect(result.current.locale).toBe('en-us'))
    expect(document.cookie).not.toContain('saas-locale=')

    act(() => {
      setActiveLocale('fr')
    })

    expect(result.current.locale).toBe('fr')
    expect(document.cookie).toContain('saas-locale=fr')
    expect(document.documentElement.lang).toBe('fr')
  })
})
