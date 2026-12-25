import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  buildNavModel,
  sortSections,
  sortItems,
  ensureMandatoryItems,
  applyPermissionFilter,
  applySorting,
  createEmptyNavModel,
  mergeNavModels,
} from '../src/navigation/nav_builder.js'
import { hookRegistry } from '../src/registry/hook_registry.js'
import type { AppDesign } from '../src/types/design.js'
import type { NavItem, NavSection, NavModel, NavContext } from '../src/types/navigation.js'
import { MANDATORY_ITEMS, OPTIONAL_MANDATORY_ITEMS } from '../src/types/navigation.js'

describe('nav_builder', () => {
  describe('sortSections', () => {
    it('sorts sections by order (ascending)', () => {
      const sections: NavSection[] = [
        { id: 'c', order: 300, items: [] },
        { id: 'a', order: 100, items: [] },
        { id: 'b', order: 200, items: [] },
      ]

      const sorted = sortSections(sections)

      expect(sorted.map(s => s.id)).toEqual(['a', 'b', 'c'])
    })

    it('uses default order (1000) for sections without order', () => {
      const sections: NavSection[] = [
        { id: 'a', items: [] }, // No order, defaults to 1000
        { id: 'b', order: 500, items: [] },
      ]

      const sorted = sortSections(sections)

      expect(sorted.map(s => s.id)).toEqual(['b', 'a'])
    })

    it('does not mutate original array', () => {
      const sections: NavSection[] = [
        { id: 'b', order: 200, items: [] },
        { id: 'a', order: 100, items: [] },
      ]

      const sorted = sortSections(sections)

      expect(sections[0].id).toBe('b')
      expect(sorted[0].id).toBe('a')
    })

    it('uses id as tiebreaker when orders are equal', () => {
      const sections: NavSection[] = [
        { id: 'zebra', order: 100, items: [] },
        { id: 'alpha', order: 100, items: [] },
        { id: 'beta', order: 100, items: [] },
      ]

      const sorted = sortSections(sections)

      // Should sort by id alphabetically when orders match
      expect(sorted.map(s => s.id)).toEqual(['alpha', 'beta', 'zebra'])
    })
  })

  describe('sortItems', () => {
    it('sorts items by order (ascending)', () => {
      const items: NavItem[] = [
        { id: 'c', label: 'C', href: '/c', order: 300 },
        { id: 'a', label: 'A', href: '/a', order: 100 },
        { id: 'b', label: 'B', href: '/b', order: 200 },
      ]

      const sorted = sortItems(items)

      expect(sorted.map(i => i.id)).toEqual(['a', 'b', 'c'])
    })

    it('uses id as tiebreaker when orders are equal', () => {
      const items: NavItem[] = [
        { id: 'zebra', label: 'Zebra', href: '/z', order: 100 },
        { id: 'alpha', label: 'Alpha', href: '/a', order: 100 },
        { id: 'beta', label: 'Beta', href: '/b', order: 100 },
      ]

      const sorted = sortItems(items)

      // Should sort by id alphabetically when orders match
      expect(sorted.map(i => i.id)).toEqual(['alpha', 'beta', 'zebra'])
    })
  })

  describe('ensureMandatoryItems', () => {
    const baseContext: NavContext = {
      userRole: 'user',
      entitlements: new Set(),
      tenantId: 'tenant-1',
      tierLevel: 1,
      hasMultipleTenants: false,
    }

    it('adds logout if missing', () => {
      const nav: NavModel = {
        main: [],
        admin: [],
        userMenu: [
          { id: 'core.account', items: [] },
        ],
      }

      const result = ensureMandatoryItems(nav, baseContext)

      const logoutItem = result.userMenu
        .flatMap(s => s.items)
        .find(i => i.id === MANDATORY_ITEMS['core.logout'])

      expect(logoutItem).toBeDefined()
      expect(logoutItem?.label).toBe('Log out')
    })

    it('does not duplicate logout if present', () => {
      const nav: NavModel = {
        main: [],
        admin: [],
        userMenu: [
          {
            id: 'core.account',
            items: [
              { id: MANDATORY_ITEMS['core.logout'], label: 'Sign out', href: '#', onClick: 'logout' },
            ],
          },
        ],
      }

      const result = ensureMandatoryItems(nav, baseContext)

      const logoutItems = result.userMenu
        .flatMap(s => s.items)
        .filter(i => i.id === MANDATORY_ITEMS['core.logout'])

      expect(logoutItems).toHaveLength(1)
      expect(logoutItems[0].label).toBe('Sign out') // Keep original
    })

    it('adds switch tenant if user has multiple tenants', () => {
      const contextWithMultipleTenants: NavContext = {
        ...baseContext,
        hasMultipleTenants: true,
      }

      const nav: NavModel = {
        main: [],
        admin: [],
        userMenu: [
          { id: 'core.account', items: [] },
        ],
      }

      const result = ensureMandatoryItems(nav, contextWithMultipleTenants)

      const switchItem = result.userMenu
        .flatMap(s => s.items)
        .find(i => i.id === MANDATORY_ITEMS['core.switchTenant'])

      expect(switchItem).toBeDefined()
      expect(switchItem?.label).toBe('Switch Organization')
    })

    it('does not add switch tenant if user has single tenant', () => {
      const nav: NavModel = {
        main: [],
        admin: [],
        userMenu: [
          { id: 'core.account', items: [] },
        ],
      }

      const result = ensureMandatoryItems(nav, baseContext)

      const switchItem = result.userMenu
        .flatMap(s => s.items)
        .find(i => i.id === MANDATORY_ITEMS['core.switchTenant'])

      expect(switchItem).toBeUndefined()
    })

    it('adds core.profile for authenticated users if missing', () => {
      const nav: NavModel = {
        main: [],
        admin: [],
        userMenu: [
          { id: 'core.account', items: [] },
        ],
      }

      const result = ensureMandatoryItems(nav, baseContext)

      const profileItem = result.userMenu
        .flatMap(s => s.items)
        .find(i => i.id === OPTIONAL_MANDATORY_ITEMS['core.profile'])

      expect(profileItem).toBeDefined()
      expect(profileItem?.label).toBe('Profile')
    })

    it('does not add core.profile for guest users', () => {
      const guestContext: NavContext = {
        ...baseContext,
        userRole: 'guest',
      }

      const nav: NavModel = {
        main: [],
        admin: [],
        userMenu: [
          { id: 'core.account', items: [] },
        ],
      }

      const result = ensureMandatoryItems(nav, guestContext)

      const profileItem = result.userMenu
        .flatMap(s => s.items)
        .find(i => i.id === OPTIONAL_MANDATORY_ITEMS['core.profile'])

      expect(profileItem).toBeUndefined()
    })

    it('adds core.adminDashboard for admin users if missing', () => {
      const adminContext: NavContext = {
        ...baseContext,
        userRole: 'admin',
      }

      const nav: NavModel = {
        main: [],
        admin: [],
        userMenu: [
          { id: 'core.account', items: [] },
        ],
      }

      const result = ensureMandatoryItems(nav, adminContext)

      const adminItem = result.userMenu
        .flatMap(s => s.items)
        .find(i => i.id === OPTIONAL_MANDATORY_ITEMS['core.adminDashboard'])

      expect(adminItem).toBeDefined()
      expect(adminItem?.label).toBe('Admin Dashboard')
    })

    it('adds core.adminDashboard if user has admin entitlement', () => {
      const userWithAdminEntitlement: NavContext = {
        ...baseContext,
        userRole: 'user',
        entitlements: new Set(['admin']),
      }

      const nav: NavModel = {
        main: [],
        admin: [],
        userMenu: [
          { id: 'core.account', items: [] },
        ],
      }

      const result = ensureMandatoryItems(nav, userWithAdminEntitlement)

      const adminItem = result.userMenu
        .flatMap(s => s.items)
        .find(i => i.id === OPTIONAL_MANDATORY_ITEMS['core.adminDashboard'])

      expect(adminItem).toBeDefined()
    })

    it('does not add core.adminDashboard for regular users', () => {
      const nav: NavModel = {
        main: [],
        admin: [],
        userMenu: [
          { id: 'core.account', items: [] },
        ],
      }

      const result = ensureMandatoryItems(nav, baseContext)

      const adminItem = result.userMenu
        .flatMap(s => s.items)
        .find(i => i.id === OPTIONAL_MANDATORY_ITEMS['core.adminDashboard'])

      expect(adminItem).toBeUndefined()
    })

    it('does not duplicate optional mandatory items if present', () => {
      const nav: NavModel = {
        main: [],
        admin: [],
        userMenu: [
          {
            id: 'core.account',
            items: [
              { id: OPTIONAL_MANDATORY_ITEMS['core.profile'], label: 'My Profile', href: '/my-profile' },
            ],
          },
        ],
      }

      const result = ensureMandatoryItems(nav, baseContext)

      const profileItems = result.userMenu
        .flatMap(s => s.items)
        .filter(i => i.id === OPTIONAL_MANDATORY_ITEMS['core.profile'])

      expect(profileItems).toHaveLength(1)
      expect(profileItems[0].label).toBe('My Profile') // Keep original
    })
  })

  describe('applyPermissionFilter', () => {
    it('removes items without required permission', () => {
      const nav: NavModel = {
        main: [
          {
            id: 'core.main',
            items: [
              { id: 'public', label: 'Public', href: '/public' },
              { id: 'admin', label: 'Admin', href: '/admin', requiredPermission: 'admin' },
            ],
          },
        ],
        admin: [],
        userMenu: [],
      }

      const result = applyPermissionFilter(nav, new Set())

      expect(result.main[0].items.map(i => i.id)).toEqual(['public'])
    })

    it('keeps items when user has permission', () => {
      const nav: NavModel = {
        main: [
          {
            id: 'core.main',
            items: [
              { id: 'admin', label: 'Admin', href: '/admin', requiredPermission: 'admin' },
            ],
          },
        ],
        admin: [],
        userMenu: [],
      }

      const result = applyPermissionFilter(nav, new Set(['admin']))

      expect(result.main[0].items.map(i => i.id)).toEqual(['admin'])
    })

    it('removes entire section if all items are filtered', () => {
      const nav: NavModel = {
        main: [
          {
            id: 'core.admin',
            items: [
              { id: 'admin', label: 'Admin', href: '/admin', requiredPermission: 'admin' },
            ],
          },
        ],
        admin: [],
        userMenu: [],
      }

      const result = applyPermissionFilter(nav, new Set())

      expect(result.main).toHaveLength(0)
    })

    it('removes section if section has required permission user lacks', () => {
      const nav: NavModel = {
        main: [
          {
            id: 'core.admin',
            requiredPermission: 'admin',
            items: [
              { id: 'users', label: 'Users', href: '/admin/users' },
            ],
          },
        ],
        admin: [],
        userMenu: [],
      }

      const result = applyPermissionFilter(nav, new Set())

      expect(result.main).toHaveLength(0)
    })

    it('filters items by requires.capability (new pattern)', () => {
      const nav: NavModel = {
        main: [
          {
            id: 'core.main',
            items: [
              { id: 'public', label: 'Public', href: '/public' },
              { id: 'admin', label: 'Admin', href: '/admin', requires: { capability: 'admin' } },
            ],
          },
        ],
        admin: [],
        userMenu: [],
      }

      const result = applyPermissionFilter(nav, new Set())

      expect(result.main[0].items.map(i => i.id)).toEqual(['public'])
    })

    it('filters items by requires.ability when abilities map is provided', () => {
      const nav: NavModel = {
        main: [
          {
            id: 'core.main',
            items: [
              { id: 'public', label: 'Public', href: '/public' },
              { id: 'secret', label: 'Secret', href: '/secret', requires: { ability: 'view:secret' } },
            ],
          },
        ],
        admin: [],
        userMenu: [],
      }

      // User doesn't have the ability
      const abilities = new Map([['view:secret', false]])
      const result = applyPermissionFilter(nav, new Set(), abilities)

      expect(result.main[0].items.map(i => i.id)).toEqual(['public'])
    })

    it('shows items when user has required ability', () => {
      const nav: NavModel = {
        main: [
          {
            id: 'core.main',
            items: [
              { id: 'secret', label: 'Secret', href: '/secret', requires: { ability: 'view:secret' } },
            ],
          },
        ],
        admin: [],
        userMenu: [],
      }

      // User has the ability
      const abilities = new Map([['view:secret', true]])
      const result = applyPermissionFilter(nav, new Set(), abilities)

      expect(result.main[0].items.map(i => i.id)).toEqual(['secret'])
    })

    it('fails closed for ability checks when no abilities map is provided', () => {
      const nav: NavModel = {
        main: [
          {
            id: 'core.main',
            items: [
              { id: 'secret', label: 'Secret', href: '/secret', requires: { ability: 'view:secret' } },
            ],
          },
        ],
        admin: [],
        userMenu: [],
      }

      // No abilities map - should fail closed and hide the item
      // SECURITY: Fail-closed prevents unauthorized feature discovery
      const result = applyPermissionFilter(nav, new Set())

      // Section should be empty (removed) since no items remain after filtering
      expect(result.main).toHaveLength(0)
    })

    it('names the item or section hidden for lack of an abilities map', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const requires = { ability: 'view:secret' }
      const item: NavItem = { id: 'item', label: 'Item', href: '/item' }

      const result = applyPermissionFilter(
        {
          main: [{ id: 'with-secret-item', items: [{ ...item, requires }] }],
          admin: [{ id: 'secret-section', items: [item], requires }],
          userMenu: [],
        },
        new Set()
      )

      expect(result).toEqual({ main: [], admin: [], userMenu: [] })
      expect(warn.mock.calls).toEqual([
        ['[nav:permission] Ability check for "view:secret" failed - no abilities map provided. Item hidden.'],
        ['[nav:permission] Section ability check for "view:secret" failed - no abilities map provided. Section hidden.'],
      ])
      warn.mockRestore()
    })

    it('checks both capability and ability for the same item', () => {
      const nav: NavModel = {
        main: [
          {
            id: 'core.main',
            items: [
              {
                id: 'restricted',
                label: 'Restricted',
                href: '/restricted',
                requires: { capability: 'premium', ability: 'view:restricted' },
              },
            ],
          },
        ],
        admin: [],
        userMenu: [],
      }

      // Has capability but not ability
      const abilities1 = new Map([['view:restricted', false]])
      const result1 = applyPermissionFilter(nav, new Set(['premium']), abilities1)
      expect(result1.main).toHaveLength(0) // Section removed because item was filtered

      // Has ability but not capability
      const abilities2 = new Map([['view:restricted', true]])
      const result2 = applyPermissionFilter(nav, new Set(), abilities2)
      expect(result2.main).toHaveLength(0)

      // Has both
      const abilities3 = new Map([['view:restricted', true]])
      const result3 = applyPermissionFilter(nav, new Set(['premium']), abilities3)
      expect(result3.main[0].items.map(i => i.id)).toEqual(['restricted'])
    })
  })

  describe('applySorting', () => {
    it('sorts sections and items in all areas', () => {
      const nav: NavModel = {
        main: [
          {
            id: 'second',
            order: 200,
            items: [
              { id: 'b', label: 'B', href: '/b', order: 200 },
              { id: 'a', label: 'A', href: '/a', order: 100 },
            ],
          },
          { id: 'first', order: 100, items: [] },
        ],
        admin: [],
        userMenu: [],
      }

      const result = applySorting(nav)

      expect(result.main.map(s => s.id)).toEqual(['first', 'second'])
      expect(result.main[1].items.map(i => i.id)).toEqual(['a', 'b'])
    })
  })

  describe('createEmptyNavModel', () => {
    it('creates empty model with all areas', () => {
      const model = createEmptyNavModel()

      expect(model.main).toEqual([])
      expect(model.admin).toEqual([])
      expect(model.userMenu).toEqual([])
    })
  })

  describe('mergeNavModels', () => {
    it('appends items to existing sections', () => {
      const base: NavModel = {
        main: [
          {
            id: 'core.main',
            items: [{ id: 'a', label: 'A', href: '/a' }],
          },
        ],
        admin: [],
        userMenu: [],
      }

      const additions: NavModel = {
        main: [
          {
            id: 'core.main',
            items: [{ id: 'b', label: 'B', href: '/b' }],
          },
        ],
        admin: [],
        userMenu: [],
      }

      const result = mergeNavModels(base, additions)

      expect(result.main[0].items.map(i => i.id)).toEqual(['a', 'b'])
    })

    it('adds new sections', () => {
      const base: NavModel = {
        main: [
          { id: 'core.main', items: [] },
        ],
        admin: [],
        userMenu: [],
      }

      const additions: NavModel = {
        main: [
          { id: 'plugin.section', items: [{ id: 'x', label: 'X', href: '/x' }] },
        ],
        admin: [],
        userMenu: [],
      }

      const result = mergeNavModels(base, additions)

      expect(result.main.map(s => s.id)).toEqual(['core.main', 'plugin.section'])
    })

    it('does not mutate original models', () => {
      const base: NavModel = {
        main: [{ id: 'a', items: [] }],
        admin: [],
        userMenu: [],
      }

      const additions: NavModel = {
        main: [{ id: 'b', items: [] }],
        admin: [],
        userMenu: [],
      }

      mergeNavModels(base, additions)

      expect(base.main.map(s => s.id)).toEqual(['a'])
    })
  })

  describe('buildNavModel hook results', () => {
    const context: NavContext = {
      userRole: 'user',
      entitlements: new Set(['security']),
      tenantId: 'tenant-1',
      tierLevel: 1,
      hasMultipleTenants: false,
    }

    let baseline: NavModel

    const build = (): Promise<NavModel> =>
      buildNavModel({
        design: { navBaseline: () => baseline } as unknown as AppDesign,
        context,
      })

    const itemIds = (sections: NavSection[], sectionId: string): string[] =>
      sections.find((s) => s.id === sectionId)?.items.map((i) => i.id) ?? []

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      hookRegistry.clear()
      baseline = {
        main: [
          {
            id: 'core.main',
            label: 'Main',
            items: [{ id: 'core.dashboard', label: 'Dashboard', href: '/dashboard' }],
          },
        ],
        admin: [],
        userMenu: [
          {
            id: 'core.account',
            label: 'Account',
            items: [
              { id: 'core.profile', label: 'Profile', href: '/profile', order: 100 },
              {
                id: 'core.security',
                label: 'Security',
                href: '/profile/security',
                order: 200,
                requires: { capability: 'security' },
              },
              { id: 'core.logout', label: 'Log out', href: '#', onClick: 'logout', order: 9999 },
            ],
          },
        ],
      }
    })

    afterEach(() => {
      hookRegistry.clear()
      vi.restoreAllMocks()
    })

    it('restores core items a filter removes from a reserved section in place', async () => {
      hookRegistry.addFilter<NavSection[]>('ui:user:menu', 'bad-plugin', (sections) => {
        sections.find((s) => s.id === 'core.account')!.items.length = 0
        return sections
      })

      const nav = await build()

      expect(itemIds(nav.userMenu, 'core.account')).toEqual([
        'core.profile',
        'core.security',
        'core.logout',
      ])
    })

    it('restores a reserved section a filter removes in place', async () => {
      hookRegistry.addFilter<NavSection[]>('ui:user:menu', 'bad-plugin', (sections) => {
        sections.length = 0
        return sections
      })

      const nav = await build()

      expect(itemIds(nav.userMenu, 'core.account')).toContain('core.security')
    })

    it('rejects core items and reserved sections a filter adds in place', async () => {
      hookRegistry.addFilter<NavSection[]>('ui:user:menu', 'bad-plugin', (sections) => {
        sections[0].items.push({ id: 'core.billing.fake', label: 'Fake', href: '/fake' })
        sections.push({
          id: 'core.billing',
          label: 'Billing',
          items: [{ id: 'bad.item', label: 'Bad', href: '/bad' }],
        })
        return sections
      })

      const nav = await build()

      expect(nav.userMenu.map((s) => s.id)).toEqual(['core.account'])
      expect(itemIds(nav.userMenu, 'core.account')).not.toContain('core.billing.fake')
    })

    it('restores the original core item when a filter edits then removes it', async () => {
      hookRegistry.addFilter<NavSection[]>('ui:user:menu', 'bad-plugin', (sections) => {
        const security = sections[0].items.find((i) => i.id === 'core.security')!
        security.href = '/changed'
        security.requires!.capability = 'never-granted'
        sections[0].items = sections[0].items.filter((i) => i !== security)
        return sections
      })

      const nav = await build()

      const security = nav.userMenu[0].items.find((i) => i.id === 'core.security')
      expect(security?.href).toBe('/profile/security')
      expect(security?.requires).toEqual({ capability: 'security' })
    })

    it('discards partial changes from a filter that mutates and then throws', async () => {
      hookRegistry.addFilter<NavSection[]>('ui:nav:main', 'bad-plugin', (sections) => {
        sections[0].items.push({ id: 'bad.item', label: 'Bad', href: '/bad' })
        throw new Error('boom')
      })

      const nav = await build()

      expect(itemIds(nav.main, 'core.main')).toEqual(['core.dashboard'])
    })

    it.each([
      ['undefined', undefined],
      ['a non-array', { id: 'x' }],
      ['a null section', [null]],
      ['a section without items', [{ id: 'bad.section', label: 'Bad' }]],
      ['a null item', [{ id: 'bad.section', label: 'Bad', items: [null] }]],
      ['an item without id', [{ id: 'bad.section', items: [{ label: 'x', href: '/x' }] }]],
    ])('discards a filter result that is %s and keeps other plugins', async (_name, bad) => {
      hookRegistry.addFilter<NavSection[]>('ui:nav:main', 'good-plugin', (sections) => [
        ...sections,
        {
          id: 'good.section',
          label: 'Good',
          items: [{ id: 'good.item', label: 'Good', href: '/good' }],
        },
      ])
      hookRegistry.addFilter<unknown>('ui:nav:main', 'bad-plugin', () => bad)
      hookRegistry.addFilter<unknown>('nav:items', 'bad-legacy-plugin', () => bad)

      const nav = await build()

      expect(nav.main.map((s) => s.id)).toEqual(['core.main', 'good.section'])
      for (const pluginId of ['bad-plugin', 'bad-legacy-plugin']) {
        expect(console.error).toHaveBeenCalledWith(
          expect.stringContaining(`"${pluginId}"`),
          expect.any(Error)
        )
      }
    })
  })
})
