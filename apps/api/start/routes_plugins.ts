/**
 * Plugin Routes
 *
 * This file initializes plugin routes at application startup.
 * It's imported by start/routes.ts: an error here stops startup.
 */

import router from '@adonisjs/core/services/router'
import { middleware } from '#start/kernel'
import { apiThrottle } from '#start/limiter'

const PluginsController = () => import('#controllers/plugins_controller')

/**
 * Plugin management routes (for managing plugin enable/disable per tenant).
 * These routes are part of the core application, not plugin-specific.
 */
router
  .group(() => {
    router.get('/', [PluginsController, 'index'])
    router.get('/:pluginId/status', [PluginsController, 'status'])
    router.post('/:pluginId/enable', [PluginsController, 'enable'])
    router.post('/:pluginId/disable', [PluginsController, 'disable'])
    router.put('/:pluginId/config', [PluginsController, 'updateConfig'])
  })
  .prefix('/api/v1/plugins')
  .use([middleware.auth(), middleware.tenant(), apiThrottle])
