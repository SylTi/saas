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
