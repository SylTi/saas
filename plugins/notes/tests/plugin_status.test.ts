import type { PluginStatusDTO } from '@saas/shared'
import { describe, expect, it } from 'vitest'
import { canEnableManually } from '../src/client/api.js'

function status(enabled: boolean, managedByPlan: boolean): PluginStatusDTO {
  return { pluginId: 'notes', enabled, managedByPlan, version: '1.0.0' }
}

describe('notes plugin status', () => {
  it('offers a manual enable only for a disabled plugin that no plan manages', () => {
    expect(canEnableManually(status(false, false))).toBe(true)
    expect(canEnableManually(status(false, true))).toBe(false)
    expect(canEnableManually(status(true, true))).toBe(false)
    expect(canEnableManually(status(true, false))).toBe(false)
  })
})
