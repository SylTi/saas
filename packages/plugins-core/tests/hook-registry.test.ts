import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { HookRegistry } from '../src/registry/hook_registry.js'
import { HOOK_PRIORITY, type HookTenantGate } from '../src/types/hooks.js'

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

    // The context of a plugin listener follows the arguments
    expect(pluginListener).toHaveBeenCalledWith('item', 'actor', 3, {})
    expect(coreListener).toHaveBeenCalledWith('item', 'actor', 3)
  })

  it('passes every extra argument to filters', async () => {
    const coreFilter = vi.fn((...args: unknown[]) => args[0])
    registry.registerFilter('x:filter', coreFilter)

    const result = await registry.applyFilters('x:filter', 'value', 'a', 'b')

    expect(result).toBe('value')
    expect(coreFilter).toHaveBeenCalledWith('value', 'a', 'b')
  })

  it('reports how many action handlers succeeded and failed', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    registry.addAction('x:created', 'plugin-a', () => {})
    registry.addAction('x:created', 'plugin-bad', async () => { throw new Error('boom') })
    registry.addAction('x:created', 'plugin-c', async () => {})

    expect(await registry.dispatchAction('x:created', {})).toEqual({ succeeded: 2, failed: 1 })
    expect(await registry.dispatchAction('x:unhandled', {})).toEqual({ succeeded: 0, failed: 0 })

    consoleSpy.mockRestore()
  })

  it('gives every action dispatch to the tracker, awaited or not', async () => {
    const tracked: Promise<unknown>[] = []
    registry.setActionTracker((dispatch) => tracked.push(dispatch))
    let finished = false
    registry.addAction('x:created', 'plugin-a', async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      finished = true
    })

    void registry.doAction('x:created', {})
    expect(tracked).toHaveLength(1)
    await Promise.all(tracked)
    expect(finished).toBe(true)

    registry.setActionTracker(null)
    await registry.doAction('x:created', {})
    expect(tracked).toHaveLength(1)
  })

  describe('connector', () => {
    /** Gives every listener a client named after its plugin, and records what it is asked */
    function connect(commitFails = false): { dispatches: unknown[]; outcomes: string[] } {
      const dispatches: unknown[] = []
      const outcomes: string[] = []
      registry.setConnector(async ({ hookName, tenantId, listeners }, run) => {
        dispatches.push([hookName, tenantId, listeners.map(({ pluginId }) => pluginId)])
        const result = await run(async ({ pluginId }, call) => {
          try {
            const value = await call({ tenantDb: `client of ${pluginId}` })
            outcomes.push(`${pluginId} kept`)
            return value
          } catch (error) {
            outcomes.push(`${pluginId} undone`)
            throw error
          }
        })
        if (commitFails) throw new Error('commit failed')
        return result
      })
      return { dispatches, outcomes }
    }

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
    })
    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('gives plugin listeners a client after the arguments, and the core nothing', async () => {
      const { dispatches, outcomes } = connect()
      const core = vi.fn()
      const plugin = vi.fn()
      registry.registerAction('x:created', core)
      registry.addAction('x:created', 'plugin-a', plugin)
      registry.addAction('x:created', 'plugin-b', () => {
        throw new Error('boom')
      })

      const result = await registry.dispatchAction('x:created', { tenantId: 7 }, 'extra')
      await registry.doAction('x:created', { tenantId: 7 })

      expect(result).toEqual({ succeeded: 2, failed: 1 })
      expect(core.mock.calls).toEqual([[{ tenantId: 7 }, 'extra'], [{ tenantId: 7 }]])
      const context = { tenantDb: 'client of plugin-a' }
      expect(plugin.mock.calls).toEqual([
        [{ tenantId: 7 }, 'extra', context],
        [{ tenantId: 7 }, context],
      ])
      expect(dispatches[0]).toEqual(['x:created', 7, ['plugin-a', 'plugin-b']])
      expect(outcomes.slice(0, 2)).toEqual(['plugin-a kept', 'plugin-b undone'])
    })

    it('is not used when only the core listens', async () => {
      const { dispatches } = connect()
      registry.registerAction('x:created', () => {})

      await registry.dispatchAction('x:created')

      expect(dispatches).toEqual([])
    })

    it('undoes the work of a filter whose result is refused', async () => {
      const { outcomes } = connect()
      const good = vi.fn((value: unknown) => value === 'initial')
      registry.addFilter('x:allowed', 'bad', () => 'not a boolean')
      registry.addFilter('x:allowed', 'good', good)

      const result = await registry.applyValidatedFilters<boolean>(
        'x:allowed',
        true,
        { clone: (value) => value, isValid: (value) => typeof value === 'boolean' },
        { tenantId: 7 }
      )

      expect(result).toBe(false)
      expect(good).toHaveBeenCalledWith(true, { tenantId: 7 }, { tenantDb: 'client of good' })
      expect(outcomes).toEqual(['bad undone', 'good kept'])
    })

    it('reports a failure of every handler when their work could not be kept', async () => {
      connect(true)
      registry.addAction('x:created', 'plugin-a', () => {})
      registry.addFilter('x:render', 'plugin-a', () => 'changed')

      expect(await registry.dispatchAction('x:created')).toEqual({ succeeded: 0, failed: 1 })
      expect(await registry.applyFilters('x:render', 'initial')).toBe('initial')
    })
  })

  describe('tenant gate', () => {
    const calls: string[] = []
    const gate = vi.fn<HookTenantGate>(async () => new Set(['enabled']))

    beforeEach(() => {
      calls.length = 0
      gate.mockClear()
      registry.setTenantGate(gate)
      registry.addAction('x:created', 'enabled', () => { calls.push('enabled-1') })
      registry.addAction('x:created', 'disabled', () => { calls.push('disabled') })
      registry.addAction('x:created', 'enabled', () => { calls.push('enabled-2') })
      registry.registerAction('x:created', () => { calls.push('core') })
    })

    it('runs the core and enabled plugins only, with one check per dispatch', async () => {
      const result = await registry.dispatchAction('x:created', { tenantId: 7 })

      expect(calls).toEqual(['enabled-1', 'enabled-2', 'core'])
      expect(result).toEqual({ succeeded: 3, failed: 0 })
      expect(gate).toHaveBeenCalledTimes(1)
      expect(gate).toHaveBeenCalledWith({
        hookName: 'x:created',
        tenantId: 7,
        pluginIds: ['enabled', 'disabled'],
      })
    })

    it('runs every handler without a tenant', async () => {
      for (const data of [undefined, {}, { tenantId: null }, { tenantId: 'validation' }]) {
        calls.length = 0
        await registry.doAction('x:created', data)
        expect(calls).toHaveLength(4)
      }
      expect(gate).not.toHaveBeenCalled()
    })

    it('is not asked when only the core listens', async () => {
      const listener = vi.fn()
      registry.registerAction('x:core', listener)

      await registry.doAction('x:core', { tenantId: 7 })

      expect(listener).toHaveBeenCalledTimes(1)
      expect(gate).not.toHaveBeenCalled()
    })

    it('uses the verified tenant instead of the one in the payload', async () => {
      await registry.dispatchActionForTenant(7, 'x:created', { tenantId: 8 })

      expect(gate.mock.calls[0][0].tenantId).toBe(7)
    })

    it('runs no plugin handler when the check fails', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      gate.mockRejectedValueOnce(new Error('database down'))

      const result = await registry.dispatchAction('x:created', { tenantId: 7 })

      expect(calls).toEqual(['core'])
      expect(result).toEqual({ succeeded: 1, failed: 0 })
      expect(consoleSpy).toHaveBeenCalledTimes(1)
      consoleSpy.mockRestore()
    })

    it('always runs a tenantless handler, without naming its plugin to the check', async () => {
      registry.addAction('x:created', 'global', () => { calls.push('tenantless') }, { tenantless: true })

      const result = await registry.dispatchAction('x:created', { tenantId: 7 })

      expect(calls).toEqual(['enabled-1', 'enabled-2', 'core', 'tenantless'])
      expect(result).toEqual({ succeeded: 4, failed: 0 })
      expect(gate).toHaveBeenCalledTimes(1)
      expect(gate.mock.calls[0][0].pluginIds).toEqual(['enabled', 'disabled'])
    })

    it('checks the other handlers of a plugin that has a tenantless one', async () => {
      registry.addAction('x:created', 'disabled', () => { calls.push('tenantless') }, { tenantless: true })

      await registry.dispatchAction('x:created', { tenantId: 7 })

      expect(calls).toEqual(['enabled-1', 'enabled-2', 'core', 'tenantless'])
    })

    it('is not asked when every handler is tenantless', async () => {
      registry.addAction('x:global', 'disabled', () => { calls.push('action') }, { tenantless: true })
      registry.addFilter<string>('x:global', 'disabled', (value) => `${value}-filtered`, {
        tenantless: true,
      })

      await registry.doAction('x:global', { tenantId: 7 })

      expect(calls).toEqual(['action'])
      expect(await registry.applyFilters('x:global', 'a', { tenantId: 7 })).toBe('a-filtered')
      expect(gate).not.toHaveBeenCalled()
    })

    it('runs no plugin handler for an event that was rolled back', async () => {
      registry.addAction('x:created', 'global', () => { calls.push('tenantless') }, { tenantless: true })
      gate.mockResolvedValueOnce(null)

      await registry.dispatchAction('x:created', { tenantId: 7 })

      expect(calls).toEqual(['core'])
    })

    it('keeps tenantless handlers when the check fails', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      registry.addAction('x:created', 'global', () => { calls.push('tenantless') }, { tenantless: true })
      gate.mockRejectedValueOnce(new Error('database down'))

      await registry.dispatchAction('x:created', { tenantId: 7 })

      expect(calls).toEqual(['core', 'tenantless'])
      consoleSpy.mockRestore()
    })

    it('takes a priority or options as the last argument of a registration', async () => {
      registry.registerAction('x:order', () => { calls.push('second') }, { priority: 20 })
      registry.registerAction('x:order', () => { calls.push('first') }, 10)

      await registry.doAction('x:order', {})

      expect(calls).toEqual(['first', 'second'])
    })

    it('skips the filters of disabled plugins, for the tenant of the context', async () => {
      registry.addFilter<string>('x:filter', 'enabled', (value) => `${value}-enabled`)
      registry.addFilter<string>('x:filter', 'disabled', (value) => `${value}-disabled`)
      const contract = {
        clone: (value: string) => value,
        isValid: (value: unknown): value is string => typeof value === 'string',
      }

      expect(await registry.applyFilters('x:filter', 'a', { tenantId: 7 })).toBe('a-enabled')
      expect(await registry.applyFiltersForTenant(7, 'x:filter', 'a')).toBe('a-enabled')
      expect(
        await registry.applyValidatedFilters('x:filter', 'a', contract, { tenantId: '7' })
      ).toBe('a-enabled')
      expect(await registry.applyFilters('x:filter', 'a')).toBe('a-enabled-disabled')
      // The filtered value is data, not the context of the dispatch
      expect(await registry.applyFilters<unknown>('x:other', { tenantId: 7 })).toEqual({ tenantId: 7 })
      expect(gate).toHaveBeenCalledTimes(3)
    })
  })
})
