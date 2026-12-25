import { afterEach, describe, expect, it, vi } from 'vitest'
import { ensureMandatoryItems, registerPluginTranslations } from '@saas/plugins-core'
import type { NavContext } from '@saas/plugins-core'
import { createDefaultNavModel, translateNavModel } from '@/lib/nav/build-nav-model'

const adminContext: NavContext = {
  userRole: 'admin',
  entitlements: new Set(['admin']),
  tenantId: null,
  tierLevel: 0,
  hasMultipleTenants: false,
}

describe('createDefaultNavModel', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('already contains every mandatory item for an admin', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const nav = createDefaultNavModel(adminContext)

    expect(ensureMandatoryItems(nav, adminContext)).toEqual(nav)
    expect(warn).not.toHaveBeenCalled()

    const items = nav.userMenu.flatMap((section) => section.items)
    expect(items.filter((item) => item.href === '/admin/dashboard')).toHaveLength(1)
    expect(items.find((item) => item.id === 'core.logout')?.onClick).toBe('logout')
  })
})

describe('translateNavModel', () => {
  it('resolves label keys in the given locale and falls back to the label', () => {
    registerPluginTranslations('nav-test', {
      en: { 'nav.dashboard': 'Dashboard' },
      fr: { 'nav.dashboard': 'Tableau de bord' },
    })
    const labelKey = { namespace: 'nav-test', key: 'nav.dashboard' }
    const nav = {
      main: [
        {
          id: 'main',
          label: 'Dashboard',
          labelKey,
          items: [
            { id: 'translated', label: 'Dashboard', labelKey, href: '/' },
            { id: 'plain', label: 'Reports', href: '/reports' },
            { id: 'unknown', label: 'Billing', labelKey: { namespace: 'missing', key: 'x' }, href: '/billing' },
          ],
        },
      ],
      admin: [],
      userMenu: [],
    }

    const [section] = translateNavModel(nav, 'fr').main

    expect(section.label).toBe('Tableau de bord')
    expect(section.items.map((item) => item.label)).toEqual(['Tableau de bord', 'Reports', 'Billing'])
  })
})
