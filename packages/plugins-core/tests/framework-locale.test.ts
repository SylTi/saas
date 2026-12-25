import { describe, expect, it, vi } from 'vitest'

const { useContext } = vi.hoisted(() => ({ useContext: vi.fn() }))

// Hooks run outside a React render here: the store reads its snapshot directly and memo computes its value
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useContext,
  useMemo: (factory: () => unknown) => factory(),
  useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
}))

import { usePluginLocale } from '../src/framework/framework-context.js'
import { getActiveLocale, setActiveLocale } from '../src/i18n/index.js'

describe('usePluginLocale', () => {
  it('outside a FrameworkProvider reads and sets the active locale', () => {
    useContext.mockReturnValue(null)

    const bridge = usePluginLocale()
    expect(bridge.locale).toBe(getActiveLocale())
    expect(bridge.setLocale).toBe(setActiveLocale)

    bridge.setLocale('fr')
    expect(getActiveLocale()).toBe('fr')
    expect(usePluginLocale().locale).toBe('fr')
  })

  it('returns the locale bridge the host provides', () => {
    const locale = { locale: 'fr', setLocale: vi.fn() }
    useContext.mockReturnValue({ locale })

    expect(usePluginLocale()).toBe(locale)
  })
})
