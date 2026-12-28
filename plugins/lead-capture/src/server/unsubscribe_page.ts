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

/** The confirmation page, in the language of the cookie or of Accept-Language */
export function unsubscribePage(
  valid: boolean,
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
  const title = t(valid ? 'unsubscribe.title' : 'unsubscribe.invalidTitle')
  const message = t(valid ? 'unsubscribe.done' : 'unsubscribe.invalid')

  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
</head>
<body style="font-family: system-ui, sans-serif; max-width: 32rem; margin: 4rem auto; padding: 0 1rem; line-height: 1.5;">
<h1 style="font-size: 1.5rem;">${title}</h1>
<p>${message}</p>
</body>
</html>
`
}
