import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import LoginPage from '@/app/(auth)/login/page'
import { I18nProvider } from '@/contexts/i18n-context'
import { SKELETON_TRANSLATIONS } from '@/lib/i18n/skeleton-translations'

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ isAuthenticated: false, isLoading: false }),
}))

it.each(['en', 'fr'])('renders the %s sign-in title before hydration', (locale) => {
  const html = renderToStaticMarkup(
    <I18nProvider initialLocale={locale}>
      <LoginPage />
    </I18nProvider>
  )
  const expected = SKELETON_TRANSLATIONS[locale]['auth.login.pageTitle']
    ?? SKELETON_TRANSLATIONS.en['auth.login.pageTitle']
  expect(new DOMParser().parseFromString(html, 'text/html').title).toBe(expected)
})
