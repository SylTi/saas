import { afterEach, describe, it, expect, vi } from 'vitest'
import {
  assertNoIdCollisions,
  ensureMandatoryItems,
  registerPluginTranslations,
  setPluginTranslationOverrides,
  translateNavLabel,
  type NavContext,
  type NavItem,
  type NavModel,
  type NavSection,
} from '../src/index.js'
import { design } from '../../../plugins/main-app/src/design.js'
import { translations } from '../../../plugins/main-app/src/translations.js'
import { navItemsFilter, setConfig } from '../../../plugins/nav-links/src/server.js'

const ADMIN: NavContext = {
  userRole: 'admin',
  entitlements: new Set(['admin']),
  tenantId: '1',
  tierLevel: 1,
  hasMultipleTenants: false,
}

function allEntries(nav: NavModel): Array<NavSection | NavItem> {
  return [...nav.main, ...nav.admin, ...nav.userMenu].flatMap((section) => [
    section,
    ...section.items,
  ])
}

describe('main-app baseline navigation', () => {
  afterEach(() => vi.restoreAllMocks())

  it.each([
    ['admin', ADMIN],
    ['admin with several tenants', { ...ADMIN, hasMultipleTenants: true }],
    ['user', { ...ADMIN, userRole: 'user' as const, entitlements: new Set<string>() }],
    ['guest', { ...ADMIN, userRole: 'guest' as const, entitlements: new Set<string>(), tenantId: null }],
  ])('needs no restored mandatory item for %s', (_name, context) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const baseline = design.navBaseline(context) as NavModel

    expect(ensureMandatoryItems(baseline, context)).toEqual(baseline)
    expect(warn).not.toHaveBeenCalled()
    expect(() => assertNoIdCollisions(baseline)).not.toThrow()
  })

  it('links the admin dashboard once in the user menu', () => {
    const { userMenu } = design.navBaseline(ADMIN) as NavModel
    const links = userMenu.flatMap((s) => s.items).filter((i) => i.href === '/admin/dashboard')

    expect(links.map((i) => i.id)).toEqual(['core.adminDashboard'])
  })

  it('gives every label a key that exists in the English and French catalogs', () => {
    const nav = design.navBaseline({ ...ADMIN, hasMultipleTenants: true }) as NavModel

    for (const entry of allEntries(nav)) {
      expect(entry.labelKey?.namespace).toBe('main-app')
      expect(translations.en[entry.labelKey!.key]).toBe(entry.label)
      expect(translations.fr[entry.labelKey!.key]).toBeTruthy()
    }
  })
})

describe('translateNavLabel', () => {
  const dashboard = { label: 'Dashboard', labelKey: { namespace: 'nav-test', key: 'nav.dashboard' } }

  it('returns the label until the catalog is registered, then the translation', () => {
    expect(translateNavLabel(dashboard, 'fr')).toBe('Dashboard')

    registerPluginTranslations('nav-test', {
      en: { 'nav.dashboard': 'Dashboard' },
      fr: { 'nav.dashboard': 'Tableau de bord' },
    })

    expect(translateNavLabel(dashboard, 'fr')).toBe('Tableau de bord')
    expect(translateNavLabel(dashboard, 'fr-CA')).toBe('Tableau de bord')
    expect(translateNavLabel(dashboard, 'de')).toBe('Dashboard')
  })

  it('keeps labels without a key and labels replaced by a filter', () => {
    expect(translateNavLabel({ label: 'Custom' }, 'fr')).toBe('Custom')
    expect(translateNavLabel({ ...dashboard, label: 'Home' }, 'fr')).toBe('Home')
  })

  it('applies the overrides of the design to a label, in English as in other locales', () => {
    const main = { label: 'Main', labelKey: { namespace: 'nav-override-test', key: 'nav.main' } }
    registerPluginTranslations('nav-override-test', {
      en: { 'nav.main': 'Main' },
      fr: { 'nav.main': 'Principal' },
    })
    setPluginTranslationOverrides({ 'nav-override-test': { en: { 'nav.main': 'Home' } } })

    try {
      expect(translateNavLabel(main, 'en')).toBe('Home')
      expect(translateNavLabel(main, 'fr')).toBe('Principal')
      // A filter that replaced the label still wins
      expect(translateNavLabel({ ...main, label: 'Shop' }, 'en')).toBe('Shop')
    } finally {
      setPluginTranslationOverrides(undefined)
    }
  })
})

describe('nav-links filter', () => {
  const sections: NavSection[] = [{ id: 'core.main', label: 'Main', items: [] }]

  afterEach(() => setConfig({}))

  it('leaves navigation unchanged by default', () => {
    expect(navItemsFilter(sections)).toEqual(sections)
  })

  it('preserves external links', () => {
    setConfig({ links: [{ id: 'x.docs', label: 'Docs', href: 'https://example.com', external: true }] })

    expect(navItemsFilter(sections)[0].items[0]).toMatchObject({ id: 'x.docs', external: true })
  })
})
