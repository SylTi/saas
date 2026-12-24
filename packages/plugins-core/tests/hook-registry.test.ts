import { describe, it, expect, beforeEach, vi } from 'vitest'
import { HookRegistry } from '../src/registry/hook_registry.js'
import { HOOK_PRIORITY } from '../src/types/hooks.js'

describe('HookRegistry', () => {
  let registry: HookRegistry

  beforeEach(() => {
    registry = new HookRegistry()
  })

  it('chains filters in order and returns modified data', async () => {
    registry.addFilter<string>('test:filter', 'plugin-a', (val) => val + '-a')
    registry.addFilter<string>('test:filter', 'plugin-b', (val) => val + '-b')

    const result = await registry.applyFilters('test:filter', 'start')
    expect(result).toBe('start-a-b')
  })

  it('calls all action handlers with data', async () => {
    const calls: string[] = []
    registry.addAction('test:action', 'plugin-a', () => { calls.push('a') })
    registry.addAction('test:action', 'plugin-b', () => { calls.push('b') })

    await registry.doAction('test:action', { event: true })
    expect(calls).toEqual(['a', 'b'])
  })

  it('respects priority ordering (lower number = earlier)', async () => {
    const calls: string[] = []
    registry.addAction('test:action', 'p-normal', () => { calls.push('normal') })
    registry.addAction('test:action', 'p-highest', () => { calls.push('highest') }, { priority: HOOK_PRIORITY.HIGHEST })
    registry.addAction('test:action', 'p-lowest', () => { calls.push('lowest') }, { priority: HOOK_PRIORITY.LOWEST })

    await registry.doAction('test:action', {})
    expect(calls).toEqual(['highest', 'normal', 'lowest'])
  })

  it('isolates errors — failing plugin does not break others', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const calls: string[] = []

    registry.addAction('test:action', 'plugin-a', () => { calls.push('a') })
    registry.addAction('test:action', 'plugin-bad', () => { throw new Error('boom') })
    registry.addAction('test:action', 'plugin-late', async () => { throw new Error('late boom') })
    registry.addAction('test:action', 'plugin-c', () => { calls.push('c') })

    await expect(registry.doAction('test:action', {})).resolves.toBeUndefined()
    expect(calls).toEqual(['a', 'c'])

    consoleSpy.mockRestore()
  })

  it('removeAllPluginHooks cleans up a single plugin without affecting others', () => {
    registry.addFilter('f1', 'plugin-a', (val) => val)
    registry.addAction('a1', 'plugin-a', () => {})
    registry.addFilter('f1', 'plugin-b', (val) => val)

    registry.removeAllPluginHooks('plugin-a')

    expect(registry.getFilterCount('f1')).toBe(1)
    expect(registry.getActionCount('a1')).toBe(0)
  })

  it('removeAllPluginHooks stops every filter, action and listener of the plugin only', async () => {
    const removed = vi.fn()
    const kept = vi.fn()
    const core = vi.fn()
    registry.addFilter<string>('f1', 'plugin-a', (val) => val + '-a')
    registry.addFilter<string>('f2', 'plugin-a', (val) => val + '-a')
    registry.addFilter<string>('f1', 'plugin-b', (val) => val + '-b')
    registry.addAction('auth:registered', 'plugin-a', removed)
    registry.addAction('auth:registered', 'plugin-a', removed)
    registry.addAction('auth:registered', 'plugin-b', kept)
    registry.registerAction('auth:registered', core)

    registry.removeAllPluginHooks('plugin-a')
    await registry.doAction('auth:registered', {})

    expect(await registry.applyFilters('f1', 'x')).toBe('x-b')
    expect(registry.hasFilter('f2')).toBe(false)
    expect(removed).not.toHaveBeenCalled()
    expect(kept).toHaveBeenCalledTimes(1)
    expect(core).toHaveBeenCalledTimes(1)
  })

  it('returns unregister function for action listeners', async () => {
    const calls: string[] = []
    const unregister = registry.addAction('test:action', 'plugin-a', () => {
      calls.push('a')
    })

    await registry.doAction('test:action', {})
    unregister()
    await registry.doAction('test:action', {})

    expect(calls).toEqual(['a'])
  })

  it('dispatchActionStrict throws on handler errors', async () => {
    registry.addAction('boot:strict', 'plugin-a', () => {
      throw new Error('boom')
    })

    await expect(registry.dispatchActionStrict('boot:strict', {})).rejects.toThrow('boom')
  })

  it('unregisters only one of two listeners registered with the same function', async () => {
    const listener = vi.fn()
    const unregisterFirst = registry.addAction('test:action', 'plugin-a', listener)
    const unregisterSecond = registry.addAction('test:action', 'plugin-a', listener)

    unregisterFirst()
    unregisterFirst()
    await registry.doAction('test:action', {})
    expect(listener).toHaveBeenCalledTimes(1)

    unregisterSecond()
    expect(registry.hasAction('test:action')).toBe(false)
  })

  it('unregisters only the matching filter of a plugin', async () => {
    const unregister = registry.addFilter<string>('test:filter', 'plugin-a', (val) => val + '-1')
    registry.addFilter<string>('test:filter', 'plugin-a', (val) => val + '-2')

    unregister()

    expect(await registry.applyFilters('test:filter', 'start')).toBe('start-2')
  })

  it('removeFilter and removeAction remove every handler of one plugin', () => {
    const registry = new HookRegistry()
    for (const pluginId of ['a', 'a', 'b']) {
      registry.addFilter('f', pluginId, (data) => data)
      registry.addAction('x', pluginId, () => {})
    }

    expect(registry.removeFilter('f', 'a')).toBe(true)
    expect(registry.removeAction('x', 'a')).toBe(true)
    expect(registry.getFilterCount('f')).toBe(1)
    expect(registry.getActionCount('x')).toBe(1)

    expect(registry.removeFilter('f', 'a')).toBe(false)
    expect(registry.removeAction('missing', 'b')).toBe(false)

    expect(registry.removeFilter('f', 'b')).toBe(true)
    expect(registry.removeAction('x', 'b')).toBe(true)
    expect(registry.getRegisteredHooks()).toEqual({ filters: [], actions: [] })
  })

  it('passes every dispatch argument to action listeners', async () => {
    const pluginListener = vi.fn()
    const coreListener = vi.fn()
    registry.addAction('x:created', 'plugin-a', pluginListener)
    registry.registerAction('x:created', coreListener)

    await registry.dispatchAction('x:created', 'item', 'actor', 3)

    expect(pluginListener).toHaveBeenCalledWith('item', 'actor', 3)
    expect(coreListener).toHaveBeenCalledWith('item', 'actor', 3)
  })

  it('passes every extra argument to filters', async () => {
    const coreFilter = vi.fn((...args: unknown[]) => args[0])
    registry.registerFilter('x:filter', coreFilter)

    const result = await registry.applyFilters('x:filter', 'value', 'a', 'b')

    expect(result).toBe('value')
    expect(coreFilter).toHaveBeenCalledWith('value', 'a', 'b')
  })
})
