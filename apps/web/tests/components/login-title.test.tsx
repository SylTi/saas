import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { DocumentTitle } from '@/components/document-title'
import { I18nProvider } from '@/contexts/i18n-context'
import { SKELETON_TRANSLATIONS } from '@/lib/i18n/skeleton-translations'

const pathname = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({ usePathname: pathname }))

it('uses the configured site title outside the sign-in page', () => {
  pathname.mockReturnValue('/')
  const html = renderToStaticMarkup(
    <I18nProvider>
      <DocumentTitle siteTitle="Workshop" />
    </I18nProvider>
  )
  expect(new DOMParser().parseFromString(html, 'text/html').title).toBe('Workshop')
})

it.each(['en', 'fr'])('renders the %s sign-in title before hydration', (locale) => {
  pathname.mockReturnValue('/login')
  const html = renderToStaticMarkup(
    <I18nProvider initialLocale={locale}>
      <DocumentTitle siteTitle="Workshop" />
    </I18nProvider>
  )
  const expected = SKELETON_TRANSLATIONS[locale]['auth.login.pageTitle']
    ?? SKELETON_TRANSLATIONS.en['auth.login.pageTitle']
  expect(new DOMParser().parseFromString(html, 'text/html').title).toBe(expected)
})

it('leaves the title to the metadata of a main-app public page', () => {
  pathname.mockReturnValue('/legal')
  const html = renderToStaticMarkup(
    <I18nProvider>
      <DocumentTitle siteTitle="Workshop" pagesWithOwnTitle={['/legal']} />
    </I18nProvider>
  )
  expect(html).toBe('')
})
