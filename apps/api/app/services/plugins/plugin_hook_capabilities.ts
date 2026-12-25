/**
 * Plugin Hook Capabilities
 *
 * Runtime check that a plugin may listen to a core hook, and isolation of the handlers
 * of core actions from the request that triggers them.
 */

import app from '@adonisjs/core/services/app'
import {
  ACTION_HOOKS,
  getRequiredHookCapability,
  type ActionCallback,
  type PluginManifest,
} from '@saas/plugins-core'
import { PluginBootError } from '#exceptions/plugin_errors'
import { runAfterTransaction } from '#utils/rls_transaction'
import { pluginCapabilityService } from './plugin_capability_service.js'

const ACTION_HOOK_NAMES: ReadonlySet<string> = new Set(Object.values(ACTION_HOOKS))

/**
 * Refuse a hook the plugin did not declare the capability for.
 *
 * @throws {PluginBootError} If a UI-only plugin listens to a server action
 * @throws {PluginCapabilityError} If the capability is not granted
 */
export function assertHookAllowed(manifest: PluginManifest, hook: string): void {
  if (manifest.tier === 'A' && ACTION_HOOK_NAMES.has(hook)) {
    throw new PluginBootError(
      manifest.pluginId,
      'hooks',
      `Tier A plugins cannot listen to the server action "${hook}"`
    )
  }

  const capability = getRequiredHookCapability(hook)
  if (capability) {
    pluginCapabilityService.requireCapability(manifest.pluginId, capability)
  }
}

/**
 * Whether plugin handlers of this hook run detached from the request: every core action
 * except resource registration, whose errors must reach the boot service.
 */
export function isDetachedAction(hook: string): boolean {
  return ACTION_HOOK_NAMES.has(hook) && hook !== ACTION_HOOKS['app:resources.register']
}

/**
 * Make a plugin handler safe to call from a request that does not wait for it.
 *
 * Core actions are fired without being awaited: the handler runs after the transaction in
 * progress commits, on its own connection, and its errors are logged. Actions defined by
 * plugins are left unchanged, because the plugin that fires them may await them inside its
 * transaction.
 */
export function detachActionHandler(
  pluginId: string,
  hook: string,
  handler: ActionCallback
): ActionCallback {
  if (!isDetachedAction(hook)) {
    return handler
  }

  return (...args) =>
    runAfterTransaction(async () => {
      try {
        await handler(...args)
      } catch (error) {
        // Not the logger service: it is not set yet when the 'app:boot' handlers run
        const logger = await app.container.make('logger')
        logger.error({ err: error, pluginId, hook }, 'Plugin action handler failed')
      }
    })
}
