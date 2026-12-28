import { afterEach, describe, expect, it } from 'vitest'
import {
  BASE_LOCALE,
  getActiveLocale,
  getDefaultLocale,
  matchAcceptLanguage,
  registerPluginTranslations,
  resolveDesignDefaultLocale,
  resolveLocale,
  setDefaultLocale,
  setPluginTranslationOverrides,
  subscribeToTranslations,
  translateDeclaredText,
  translatePlugin,
} from '../src/i18n/index.js'

afterEach(() => {
  setDefaultLocale(BASE_LOCALE)
})

describe('resolveDesignDefaultLocale', () => {
  it('is the base locale when the design sets no default locale', () => {
    expect(resolveDesignDefaultLocale({})).toBe('en')
  })

  it('returns a supported default locale', () => {
    expect(resolveDesignDefaultLocale({ defaultLocale: 'fr' })).toBe('fr')
  })

  it.each(['de', 'FR', 'fr-CA', '', 42])('rejects the unsupported value %j', (defaultLocale) => {
    expect(() => resolveDesignDefaultLocale({ defaultLocale })).toThrow(/AppDesign\.defaultLocale .* is not supported/)
  })
})

describe('setDefaultLocale', () => {
  it('rejects an unsupported locale and keeps the current default', () => {
    expect(() => setDefaultLocale('de')).toThrow(/not supported/)
    expect(getDefaultLocale()).toBe('en')
  })
})

describe('matchAcceptLanguage', () => {
  it.each([
    ['fr-CA;q=0.9, en', 'en'],
    ['fr-CA, en;q=0.9', 'fr'],
    ['de, en;q=0.5, fr;q=0.8', 'fr'],
    ['de-DE, de;q=0.9', null],
    ['fr;q=0, en', 'en'],
    [' , ', null],
    [null, null],
  ])('%j gives %j', (header, expected) => {
    expect(matchAcceptLanguage(header)).toBe(expected)
  })
})

describe('resolveLocale', () => {
  const cases: Array<[string | undefined, string | null, string, string]> = [
    // cookie, Accept-Language, without defaultLocale, with defaultLocale 'fr'
    [' EN ', 'fr', 'en', 'en'],
    [' FR ', 'de', 'fr', 'fr'],
    ['de', 'en-US', 'en', 'en'],
    ['de', 'fr-CA', 'fr', 'fr'],
    [undefined, 'de', 'en', 'fr'],
    ['', 'es, it', 'en', 'fr'],
    [undefined, null, 'en', 'fr'],
  ]

  it.each(cases)('cookie %j, Accept-Language %j: %s without default, %s with default fr', (cookie, acceptLanguage, withoutDefault, withDefault) => {
    expect(resolveLocale({ cookie, acceptLanguage })).toBe(withoutDefault)
    setDefaultLocale('fr')
    expect(resolveLocale({ cookie, acceptLanguage })).toBe(withDefault)
  })
})

describe('catalogs and active locale', () => {
  it('follow the default locale until a locale is set, and fall back to the base catalog', () => {
    registerPluginTranslations('locales-test', { en: { hello: 'Hello', only: 'English only' }, fr: { hello: 'Bonjour' } })
    setDefaultLocale('fr')

    expect(getActiveLocale()).toBe('fr')
    expect(translatePlugin('locales-test', 'hello')).toBe('Bonjour')
    expect(translatePlugin('locales-test', 'only')).toBe('English only')
  })
})

describe('translateDeclaredText', () => {
  registerPluginTranslations('declared-test', {
    en: { read: 'Read your notes', enOnly: 'English only' },
    fr: { read: 'Lire vos notes', frOnly: 'Français seulement' },
  })
  const key = (k: string) => ({ namespace: 'declared-test', key: k })

  it('resolves the key in the requested locale and in its language', () => {
    expect(translateDeclaredText('Read', key('read'), 'fr')).toBe('Lire vos notes')
    expect(translateDeclaredText('Read', key('read'), 'fr-CA')).toBe('Lire vos notes')
    expect(translateDeclaredText('Read', key('read'), 'en')).toBe('Read your notes')
  })

  it('reads the active locale when no locale is given', () => {
    setDefaultLocale('fr')
    expect(translateDeclaredText('Read', key('read'))).toBe('Lire vos notes')
  })

  it('falls back to the default locale, then the base locale, then the plain text', () => {
    setDefaultLocale('fr')
    expect(translateDeclaredText('Fallback', key('frOnly'), 'de')).toBe('Français seulement')
    expect(translateDeclaredText('Fallback', key('enOnly'), 'fr')).toBe('English only')
    expect(translateDeclaredText('Fallback', key('missing'), 'fr')).toBe('Fallback')
    expect(translateDeclaredText('Fallback', { namespace: 'unregistered', key: 'read' }, 'fr')).toBe('Fallback')
  })

  it('keeps a plain text without a key unchanged', () => {
    expect(translateDeclaredText('Read your notes', undefined, 'fr')).toBe('Read your notes')
    expect(translateDeclaredText(null, null, 'fr')).toBeNull()
    expect(translateDeclaredText(undefined, key('missing'), 'fr')).toBeUndefined()
  })
})

describe('setPluginTranslationOverrides', () => {
  afterEach(() => {
    setPluginTranslationOverrides(undefined)
  })

  it('rewords keys of a plugin catalog registered before or after, and keeps the others', () => {
    registerPluginTranslations('before-test', {
      en: { hello: 'Hello', bye: 'Bye' },
      fr: { hello: 'Bonjour', bye: 'Au revoir' },
    })
    setPluginTranslationOverrides({
      'before-test': { FR: { hello: 'Salut' } },
      'after-test': { en: { title: 'Workshop' }, de: { title: 'Werkstatt' } },
    })
    registerPluginTranslations('after-test', { en: { title: 'Notes', body: 'Body' } })

    expect(translatePlugin('before-test', 'hello', { locale: 'fr' })).toBe('Salut')
    expect(translatePlugin('before-test', 'bye', { locale: 'fr' })).toBe('Au revoir')
    expect(translatePlugin('before-test', 'hello', { locale: 'en' })).toBe('Hello')
    expect(translatePlugin('after-test', 'title', { locale: 'en' })).toBe('Workshop')
    expect(translatePlugin('after-test', 'title', { locale: 'de' })).toBe('Werkstatt')
    expect(translatePlugin('after-test', 'body', { locale: 'en' })).toBe('Body')
  })

  it('restores the plugin texts when the overrides are removed', () => {
    registerPluginTranslations('restore-test', { en: { hello: 'Hello' } })
    setPluginTranslationOverrides({ 'restore-test': { en: { hello: 'Hi' } } })
    expect(translatePlugin('restore-test', 'hello', { locale: 'en' })).toBe('Hi')

    setPluginTranslationOverrides(undefined)
    expect(translatePlugin('restore-test', 'hello', { locale: 'en' })).toBe('Hello')
  })
})

describe('subscribeToTranslations', () => {
  it('tells listeners when catalogs are registered or the overrides change, until unsubscribed', () => {
    let calls = 0
    const unsubscribe = subscribeToTranslations(() => {
      calls += 1
    })

    registerPluginTranslations('listened-test', { en: { hello: 'Hello' } })
    setPluginTranslationOverrides({ 'listened-test': { en: { hello: 'Hi' } } })
    setPluginTranslationOverrides(undefined)
    expect(calls).toBe(3)

    unsubscribe()
    registerPluginTranslations('listened-test', { en: { hello: 'Hello' } })
    expect(calls).toBe(3)
  })
})
