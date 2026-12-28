import {
  designRegistry,
  resolveLocale,
  setPluginTranslationOverrides,
  translatePlugin,
} from '@saas/plugins-core'
import type { LeadCaptureTranslationKey } from '../translations.js'

/** Cookie of the language the user picked in the web app */
const LOCALE_COOKIE = 'saas-locale'

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!
  )
}

function readCookie(header: string | undefined, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=')
    if (key === name) return decodeURIComponent(value.join('='))
  }
  return null
}

/**
 * What the page shows: the button that unsubscribes, the confirmation that it is done, or the
 * error of an invalid link
 */
export type UnsubscribeView =
  { state: 'confirm'; token: string } | { state: 'done' } | { state: 'invalid' }

/**
 * Content-Security-Policy of the page. The API sends `default-src 'none'; form-action 'none'`,
 * which would block its inline styles and its form: this one allows them, on the same origin
 * only, and still no script.
 */
export const UNSUBSCRIBE_PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"

const TEXTS: Record<
  UnsubscribeView['state'],
  { title: LeadCaptureTranslationKey; message: LeadCaptureTranslationKey }
> = {
  confirm: { title: 'unsubscribe.confirmTitle', message: 'unsubscribe.confirm' },
  done: { title: 'unsubscribe.title', message: 'unsubscribe.done' },
  invalid: { title: 'unsubscribe.invalidTitle', message: 'unsubscribe.invalid' },
}

const BUTTON_STYLE =
  'font: inherit; padding: 0.5rem 1rem; border: 0; border-radius: 0.375rem; background: #111; color: #fff; cursor: pointer;'

/** The page, in the language of the cookie or of Accept-Language */
export function unsubscribePage(
  view: UnsubscribeView,
  headers: { cookie?: string; acceptLanguage?: string }
): string {
  const locale = resolveLocale({
    cookie: readCookie(headers.cookie, LOCALE_COOKIE),
    acceptLanguage: headers.acceptLanguage,
  })
  // The API renders this page: apply the main-app's wording overrides, as the web app does
  if (designRegistry.has()) setPluginTranslationOverrides(designRegistry.get().pluginTranslations)
  const t = (key: LeadCaptureTranslationKey): string =>
    escapeHtml(translatePlugin('lead-capture', key, { locale }))
  const title = t(TEXTS[view.state].title)
  const message = t(TEXTS[view.state].message)
  // Posts to this URL: a relative action keeps the path and carries the token
  const form =
    view.state === 'confirm'
      ? `
<form method="post" action="?token=${escapeHtml(encodeURIComponent(view.token))}">
<button type="submit" style="${BUTTON_STYLE}">${t('unsubscribe.button')}</button>
</form>`
      : ''

  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
</head>
<body data-state="${view.state}" style="font-family: system-ui, sans-serif; max-width: 32rem; margin: 4rem auto; padding: 0 1rem; line-height: 1.5;">
<h1 style="font-size: 1.5rem;">${title}</h1>
<p>${message}</p>${form}
</body>
</html>
`
}
