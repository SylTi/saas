import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  designRegistry,
  registerPluginTranslations,
  setPluginTranslationOverrides,
  type AppDesign,
} from '@saas/plugins-core'
import { UNSUBSCRIBE_PAGE_CSP, unsubscribePage } from '../src/server/unsubscribe_page.js'
import { translations } from '../src/translations.js'

registerPluginTranslations('lead-capture', translations)

describe('unsubscribe page', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    setPluginTranslationOverrides(undefined)
  })

  it('speaks the language of the cookie, then of the browser', () => {
    expect(unsubscribePage({ state: 'done' }, { cookie: 'a=1; saas-locale=fr' })).toContain(
      'Vous êtes désinscrit'
    )
    expect(unsubscribePage({ state: 'invalid' }, { acceptLanguage: 'en-US,en;q=0.9' })).toContain(
      'Invalid link'
    )
  })

  it("applies the main-app's wording overrides", () => {
    const design = {
      pluginTranslations: { 'lead-capture': { fr: { 'unsubscribe.done': 'Tu es désinscrit <3' } } },
    } as unknown as AppDesign
    vi.spyOn(designRegistry, 'has').mockReturnValue(true)
    vi.spyOn(designRegistry, 'get').mockReturnValue(design)

    const page = unsubscribePage({ state: 'done' }, { acceptLanguage: 'fr' })

    expect(page).toContain('Tu es désinscrit &lt;3')
    expect(page).toContain('Désinscription confirmée')
  })

  it('asks to confirm with a form that posts the token to the same URL', () => {
    const page = unsubscribePage({ state: 'confirm', token: 'id.sig+/=' }, { acceptLanguage: 'en' })

    expect(page).toContain('Do you want to stop receiving these emails?')
    expect(page).toContain('<form method="post" action="?token=id.sig%2B%2F%3D">')
    expect(page).toContain('<button type="submit"')
    expect(page).not.toContain('<script')
  })

  it('shows no form once done or for an invalid link', () => {
    expect(unsubscribePage({ state: 'done' }, {})).not.toContain('<form')
    expect(unsubscribePage({ state: 'invalid' }, {})).not.toContain('<form')
  })

  it('names its state in an attribute that no wording override changes', () => {
    expect(unsubscribePage({ state: 'confirm', token: 't' }, {})).toContain('data-state="confirm"')
    expect(unsubscribePage({ state: 'done' }, {})).toContain('data-state="done"')
    expect(unsubscribePage({ state: 'invalid' }, {})).toContain('data-state="invalid"')
  })

  it('allows its inline styles and same-origin form, and no script', () => {
    expect(UNSUBSCRIBE_PAGE_CSP).toContain("form-action 'self'")
    expect(UNSUBSCRIBE_PAGE_CSP).toContain("style-src 'unsafe-inline'")
    expect(UNSUBSCRIBE_PAGE_CSP).toContain("default-src 'none'")
    expect(UNSUBSCRIBE_PAGE_CSP).not.toContain('script-src')
  })
})
