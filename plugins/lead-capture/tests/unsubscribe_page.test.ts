import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  designRegistry,
  registerPluginTranslations,
  setPluginTranslationOverrides,
  type AppDesign,
} from '@saas/plugins-core'
import { unsubscribePage } from '../src/server/unsubscribe_page.js'
import { translations } from '../src/translations.js'

registerPluginTranslations('lead-capture', translations)

describe('unsubscribe page', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    setPluginTranslationOverrides(undefined)
  })

  it('speaks the language of the cookie, then of the browser', () => {
    expect(unsubscribePage(true, { cookie: 'a=1; saas-locale=fr' })).toContain(
      'Vous êtes désinscrit'
    )
    expect(unsubscribePage(false, { acceptLanguage: 'en-US,en;q=0.9' })).toContain('Invalid link')
  })

  it("applies the main-app's wording overrides", () => {
    const design = {
      pluginTranslations: { 'lead-capture': { fr: { 'unsubscribe.done': 'Tu es désinscrit <3' } } },
    } as unknown as AppDesign
    vi.spyOn(designRegistry, 'has').mockReturnValue(true)
    vi.spyOn(designRegistry, 'get').mockReturnValue(design)

    const page = unsubscribePage(true, { acceptLanguage: 'fr' })

    expect(page).toContain('Tu es désinscrit &lt;3')
    expect(page).toContain('Désinscription confirmée')
  })
})
