import { describe, it, expect } from 'vitest'
import {
  validateCapabilitiesForTier,
  hasTierCFeatures,
  isValidCapability,
  TIER_A_CAPABILITIES,
  TIER_B_CAPABILITIES,
  TIER_C_CAPABILITIES,
  MAIN_APP_CAPABILITIES,
  PLUGIN_CAPABILITIES,
} from '../src/types/capabilities.js'

describe('capabilities', () => {
  describe('validateCapabilitiesForTier', () => {
    describe('tier A', () => {
      it('allows tier A capabilities', () => {
        const result = validateCapabilitiesForTier('A', [
          PLUGIN_CAPABILITIES['ui:filter:nav'],
          PLUGIN_CAPABILITIES['ui:filter:dashboard'],
        ])

        expect(result.valid).toBe(true)
        expect(result.invalidCapabilities).toHaveLength(0)
      })

      it('rejects tier B capabilities', () => {
        const result = validateCapabilitiesForTier('A', [
          PLUGIN_CAPABILITIES['app:routes'],
        ])

        expect(result.valid).toBe(false)
        expect(result.invalidCapabilities).toContain(PLUGIN_CAPABILITIES['app:routes'])
      })

      it('rejects main-app capabilities', () => {
        const result = validateCapabilitiesForTier('A', [
          PLUGIN_CAPABILITIES['ui:design:global'],
        ])

        expect(result.valid).toBe(false)
        expect(result.invalidCapabilities).toContain(PLUGIN_CAPABILITIES['ui:design:global'])
      })
    })

    describe('tier B', () => {
      it('allows tier A capabilities', () => {
        const result = validateCapabilitiesForTier('B', [
          PLUGIN_CAPABILITIES['ui:filter:nav'],
        ])

        expect(result.valid).toBe(true)
      })

      it('allows tier B capabilities', () => {
        const result = validateCapabilitiesForTier('B', [
          PLUGIN_CAPABILITIES['app:routes'],
          PLUGIN_CAPABILITIES['app:db:read'],
          PLUGIN_CAPABILITIES['app:db:write'],
        ])

        expect(result.valid).toBe(true)
        expect(result.invalidCapabilities).toHaveLength(0)
      })

      it('allows billing capabilities on tier B, C and main-app but not tier A', () => {
        const billing = [
          PLUGIN_CAPABILITIES['app:billing:read'],
          PLUGIN_CAPABILITIES['app:billing:purchase'],
        ]

        expect(validateCapabilitiesForTier('B', billing).valid).toBe(true)
        expect(validateCapabilitiesForTier('C', billing).valid).toBe(true)
        expect(validateCapabilitiesForTier('main-app', billing).valid).toBe(true)
        expect(validateCapabilitiesForTier('A', billing).invalidCapabilities).toEqual(billing)
      })

      it('allows outbound HTTP on tier B, C and main-app but not tier A', () => {
        const http = [PLUGIN_CAPABILITIES['app:http']]

        expect(validateCapabilitiesForTier('B', http).valid).toBe(true)
        expect(validateCapabilitiesForTier('C', http).valid).toBe(true)
        expect(validateCapabilitiesForTier('main-app', http).valid).toBe(true)
        expect(validateCapabilitiesForTier('A', http).invalidCapabilities).toEqual(http)
      })

      it('rejects main-app capabilities', () => {
        const result = validateCapabilitiesForTier('B', [
          PLUGIN_CAPABILITIES['ui:design:global'],
        ])

        expect(result.valid).toBe(false)
        expect(result.invalidCapabilities).toContain(PLUGIN_CAPABILITIES['ui:design:global'])
      })
    })

    describe('tier main-app', () => {
      it('allows tier A capabilities', () => {
        const result = validateCapabilitiesForTier('main-app', [
          PLUGIN_CAPABILITIES['ui:filter:nav'],
        ])

        expect(result.valid).toBe(true)
      })

      it('allows main-app capabilities', () => {
        const result = validateCapabilitiesForTier('main-app', [
          PLUGIN_CAPABILITIES['ui:design:global'],
          PLUGIN_CAPABILITIES['ui:nav:baseline'],
        ])

        expect(result.valid).toBe(true)
        expect(result.invalidCapabilities).toHaveLength(0)
      })

      it('allows tier B capabilities', () => {
        const result = validateCapabilitiesForTier('main-app', [
          PLUGIN_CAPABILITIES['app:routes'],
          PLUGIN_CAPABILITIES['app:db:read'],
          PLUGIN_CAPABILITIES['app:db:write'],
        ])

        expect(result.valid).toBe(true)
        expect(result.invalidCapabilities).toHaveLength(0)
      })

      it('allows every tier C capability', () => {
        const result = validateCapabilitiesForTier('main-app', TIER_C_CAPABILITIES)

        expect(result.valid).toBe(true)
        expect(result.invalidCapabilities).toHaveLength(0)
      })
    })

    describe('tier C', () => {
      it('allows tier B capabilities', () => {
        const result = validateCapabilitiesForTier('C', [
          PLUGIN_CAPABILITIES['app:routes'],
          PLUGIN_CAPABILITIES['app:db:read'],
        ])

        expect(result.valid).toBe(true)
      })

      it('allows core platform capabilities', () => {
        const result = validateCapabilitiesForTier('C', [
          PLUGIN_CAPABILITIES['core:service:users:read'],
          PLUGIN_CAPABILITIES['core:service:resources:read'],
          PLUGIN_CAPABILITIES['core:service:permissions:manage'],
          PLUGIN_CAPABILITIES['core:service:notifications:send'],
          PLUGIN_CAPABILITIES['core:hooks:define'],
          PLUGIN_CAPABILITIES['core:entity:fk:users'],
        ])

        expect(result.valid).toBe(true)
        expect(result.invalidCapabilities).toHaveLength(0)
      })

      it('allows mail sending and mail contacts on tier C and main-app only', () => {
        const mail = [
          PLUGIN_CAPABILITIES['core:service:mail:send'],
          PLUGIN_CAPABILITIES['core:service:mail:contacts'],
        ]

        expect(validateCapabilitiesForTier('C', mail).valid).toBe(true)
        expect(validateCapabilitiesForTier('main-app', mail).valid).toBe(true)
        expect(validateCapabilitiesForTier('B', mail).invalidCapabilities).toEqual(mail)
        expect(validateCapabilitiesForTier('A', mail).invalidCapabilities).toEqual(mail)
      })

      it('refuses every tier C capability to tiers A and B', () => {
        for (const tier of ['A', 'B'] as const) {
          const result = validateCapabilitiesForTier(tier, TIER_C_CAPABILITIES)

          expect(result.invalidCapabilities).toEqual(TIER_C_CAPABILITIES)
        }
      })
    })
  })

  describe('hasTierCFeatures', () => {
    it('is true for tier C and main-app only', () => {
      expect(hasTierCFeatures('C')).toBe(true)
      expect(hasTierCFeatures('main-app')).toBe(true)
      expect(hasTierCFeatures('B')).toBe(false)
      expect(hasTierCFeatures('A')).toBe(false)
    })
  })

  describe('isValidCapability', () => {
    it('returns true for valid capabilities', () => {
      expect(isValidCapability('ui:filter:nav')).toBe(true)
      expect(isValidCapability('app:routes')).toBe(true)
      expect(isValidCapability('core:service:users:read')).toBe(true)
      expect(isValidCapability('ui:design:global')).toBe(true)
      expect(isValidCapability('ui:nav:baseline')).toBe(true)
    })

    it('returns false for invalid capabilities', () => {
      expect(isValidCapability('invalid')).toBe(false)
      expect(isValidCapability('ui:invalid')).toBe(false)
      expect(isValidCapability('')).toBe(false)
    })
  })

  describe('capability arrays', () => {
    it('TIER_A_CAPABILITIES contains only UI capabilities', () => {
      for (const cap of TIER_A_CAPABILITIES) {
        expect(cap.startsWith('ui:')).toBe(true)
      }
    })

    it('TIER_B_CAPABILITIES contains only app capabilities', () => {
      for (const cap of TIER_B_CAPABILITIES) {
        expect(cap.startsWith('app:')).toBe(true)
      }
    })

    it('MAIN_APP_CAPABILITIES contains design and nav baseline', () => {
      expect(MAIN_APP_CAPABILITIES).toContain('ui:design:global')
      expect(MAIN_APP_CAPABILITIES).toContain('ui:nav:baseline')
    })

    it('TIER_C_CAPABILITIES contains only core capabilities', () => {
      for (const cap of TIER_C_CAPABILITIES) {
        expect(cap.startsWith('core:')).toBe(true)
      }
    })
  })
})
