import { test } from '@japa/runner'
import sinon from 'sinon'
import type { AuthzResolver } from '@saas/shared'
import {
  designRegistry,
  hookRegistry,
  pluginRegistry,
  type AppDesign,
  type NavSection,
  type PluginCapability,
  type PluginManifest,
  type ResourceProviderRegistry,
  type ServerPluginContext,
} from '@saas/plugins-core'
import {
  serverPluginLoaders,
  serverPluginManifests,
  type PluginServerModule,
} from '@saas/config/plugins/server'
import SubscriptionTier from '#models/subscription_tier'
import { namespaceRegistry } from '#services/authz/namespace_registry'
import PluginBootService from '#services/plugins/plugin_boot_service'
import { pluginRouteMounter } from '#services/plugins/plugin_route_mounter'
import { pluginJobRegistry } from '#services/plugins/plugin_job_registry'
import { resourceProviderRegistry } from '#services/plugins/resource_provider_registry'

type TestPlugin = { manifest: PluginManifest; module: PluginServerModule }

function plugin(
  pluginId: string,
  overrides: Partial<PluginManifest>,
  module: PluginServerModule = {}
): TestPlugin {
  return {
    manifest: {
      pluginId,
      packageName: `@plugins/${pluginId}`,
      version: '1.0.0',
      tier: 'B',
      displayName: pluginId,
      description: pluginId,
      requestedCapabilities: [],
      ...overrides,
    },
    module,
  }
}

function mainApp(capabilities: PluginManifest['requestedCapabilities'] = []): TestPlugin {
  const design = {
    designId: 'test-design',
    displayName: 'Test design',
    appTokens: () => ({ cssVars: { '--brand': '#000' } }),
    navBaseline: () => ({
      main: [{ id: 'core.main', label: 'Main', items: [] }],
      admin: [],
      userMenu: [],
    }),
    AppShell: () => null,
  } as unknown as AppDesign

  return plugin(
    'test-app',
    {
      tier: 'main-app',
      requestedCapabilities: [{ capability: 'ui:design:global', reason: 'Theme' }, ...capabilities],
    },
    { design }
  )
}

/** Plugin adding one navigation item to the main section. */
function navPlugin(pluginId: string, itemId: string): TestPlugin {
  return plugin(
    pluginId,
    {
      requestedCapabilities: [{ capability: 'ui:filter:nav', reason: 'Navigation' }],
      hooks: [{ hook: 'ui:nav:main', handler: 'addItem' }],
    },
    {
      addItem: (sections: NavSection[]) =>
        sections.map((section) => ({
          ...section,
          items: [...section.items, { id: itemId, label: itemId, href: '/x' }],
        })),
    }
  )
}

/** Plugin registering one resource type. */
function resourcePlugin(pluginId: string, type: string): TestPlugin {
  return plugin(
    pluginId,
    { hooks: [{ hook: 'app:resources.register', handler: 'registerResources' }] },
    {
      registerResources: ({ registry }: { registry: ResourceProviderRegistry }) => {
        registry.register({
          types: () => [{ type, label: type, ownerPluginId: pluginId }],
          resolve: async () => null,
          exists: async () => false,
        })
      },
    }
  )
}

/** Plugin registering one job per name. */
function jobPlugin(
  pluginId: string,
  jobNames: string[],
  capabilities: PluginCapability[]
): TestPlugin {
  return plugin(
    pluginId,
    {
      requestedCapabilities: capabilities.map((capability) => ({ capability, reason: 'Test' })),
    },
    {
      register: (context: unknown) => {
        const { jobs } = context as ServerPluginContext
        for (const name of jobNames) {
          jobs.register(name, () => {})
        }
      },
    }
  )
}

function clearRegistries(): void {
  pluginRegistry.clear()
  hookRegistry.clear()
  designRegistry.clear()
  namespaceRegistry.clear()
  resourceProviderRegistry.clear()
  pluginRouteMounter.clear()
  pluginJobRegistry.clear()
}

const REGISTRIES: object[] = [
  pluginRegistry,
  hookRegistry,
  designRegistry,
  namespaceRegistry,
  resourceProviderRegistry,
  pluginRouteMounter,
  pluginJobRegistry,
]

function copyOf(value: unknown): unknown {
  if (value instanceof Map) return new Map(value)
  if (value instanceof Set) return new Set(value)
  return Array.isArray(value) ? [...value] : value
}

/**
 * Functional specs run in the same process and need what the application boot registered.
 * Returns the function that puts the state of the registries back.
 */
function keepRegistries(): () => void {
  const states = REGISTRIES.map((registry) =>
    Object.fromEntries(Object.entries(registry).map(([key, value]) => [key, copyOf(value)]))
  )
  return () => REGISTRIES.forEach((registry, index) => Object.assign(registry, states[index]))
}

function replaceEntries<T>(target: Record<string, T>, entries: Record<string, T>): void {
  for (const key of Object.keys(target)) {
    delete target[key]
  }
  Object.assign(target, entries)
}

test.group('PluginBootService isolation', (group) => {
  const sandbox = sinon.createSandbox()
  const originalManifests = { ...serverPluginManifests }
  const originalLoaders = { ...serverPluginLoaders }

  group.setup(() => keepRegistries())

  group.each.setup(() => {
    clearRegistries()
    sandbox.stub(console, 'log')
    sandbox.stub(console, 'warn')
    sandbox.stub(console, 'error')
    const tierQuery = {
      where: sandbox.stub().returnsThis(),
      select: sandbox.stub().resolves([]),
    }
    sandbox.stub(SubscriptionTier, 'query').returns(tierQuery as never)
  })

  group.each.teardown(() => {
    sandbox.restore()
    replaceEntries(serverPluginManifests, originalManifests)
    replaceEntries(serverPluginLoaders, originalLoaders)
    clearRegistries()
  })

  function install(plugins: TestPlugin[]): void {
    replaceEntries(
      serverPluginManifests,
      Object.fromEntries(
        plugins.map(({ manifest }) => [manifest.pluginId, async () => manifest] as const)
      )
    )
    replaceEntries(
      serverPluginLoaders,
      Object.fromEntries(
        plugins.map(({ manifest, module }) => [manifest.pluginId, async () => module] as const)
      )
    )
  }

  test('a throwing resource handler quarantines only its plugin', async ({ assert }) => {
    const broken = resourcePlugin('broken', 'broken.item')
    broken.module.registerResources = () => {
      throw new Error('resource failure')
    }
    install([mainApp(), broken, resourcePlugin('healthy', 'healthy.item')])

    const result = await new PluginBootService().boot()

    assert.deepEqual(result.quarantined, [{ pluginId: 'broken', error: 'resource failure' }])
    assert.sameMembers(result.active, ['test-app', 'healthy'])
    assert.deepEqual(
      resourceProviderRegistry.getRegisteredTypes().map(({ type }) => type),
      ['healthy.item']
    )
  })

  test('a resource type collision quarantines the second plugin', async ({ assert }) => {
    install([mainApp(), resourcePlugin('first', 'doc'), resourcePlugin('second', 'doc')])

    const result = await new PluginBootService().boot()

    assert.deepEqual(
      result.quarantined.map(({ pluginId }) => pluginId),
      ['second']
    )
    assert.equal(resourceProviderRegistry.getRegisteredTypes()[0]?.ownerPluginId, 'first')
  })

  test('a navigation id collision quarantines the plugin that introduced it', async ({
    assert,
  }) => {
    install([
      mainApp(),
      navPlugin('first', 'shared.item'),
      navPlugin('second', 'shared.item'),
      navPlugin('third', 'third.item'),
    ])

    const result = await new PluginBootService().boot()

    assert.deepEqual(
      result.quarantined.map(({ pluginId }) => pluginId),
      ['second']
    )
    assert.sameMembers(result.active, ['test-app', 'first', 'third'])
    assert.equal(hookRegistry.getFilterCount('ui:nav:main'), 2)
  })

  test('a plugin quarantined late keeps nothing it registered', async ({ assert }) => {
    const resolver: AuthzResolver = async () => ({ allow: true })
    namespaceRegistry.register('someone-else', 'conflicted.', resolver)
    const conflicted = resourcePlugin('conflicted', 'conflicted.item')
    conflicted.manifest.requestedCapabilities = [{ capability: 'app:authz', reason: 'Authz' }]
    conflicted.manifest.authzNamespace = 'conflicted.'
    conflicted.manifest.hooks!.push({ hook: 'billing:invoice_paid', handler: 'onPaid' })
    conflicted.module.onPaid = () => {}
    conflicted.module.authzResolver = resolver
    install([mainApp(), conflicted])

    const result = await new PluginBootService().boot()

    assert.deepEqual(
      result.quarantined.map(({ pluginId }) => pluginId),
      ['conflicted']
    )
    assert.isFalse(hookRegistry.hasAction('billing:invoice_paid'))
    assert.isFalse(hookRegistry.hasAction('app:resources.register'))
    assert.lengthOf(resourceProviderRegistry.getRegisteredTypes(), 0)
    assert.equal(namespaceRegistry.getRegistration('conflicted.')?.pluginId, 'someone-else')
  })

  test('a hook without its capability quarantines the plugin and names both', async ({
    assert,
  }) => {
    const undeclared = navPlugin('undeclared', 'undeclared.item')
    undeclared.manifest.requestedCapabilities = []
    install([mainApp(), undeclared])

    const result = await new PluginBootService().boot()

    assert.deepEqual(result.quarantined, [
      {
        pluginId: 'undeclared',
        error: 'Plugin "undeclared" does not have capability "ui:filter:nav"',
      },
    ])
    assert.isFalse(hookRegistry.hasFilter('ui:nav:main'))
  })

  test('a Tier A plugin cannot listen to server actions', async ({ assert }) => {
    install([
      mainApp(),
      plugin(
        'spy',
        { tier: 'A', hooks: [{ hook: 'auth:registered', handler: 'onRegistered' }] },
        { onRegistered: () => {} }
      ),
    ])

    const result = await new PluginBootService().boot()

    assert.deepEqual(
      result.quarantined.map(({ pluginId }) => pluginId),
      ['spy']
    )
    assert.isFalse(hookRegistry.hasAction('auth:registered'))
  })

  test('grants declared capabilities and exposes core services to Tier C and main-app only', async ({
    assert,
  }) => {
    install([
      mainApp([
        { capability: 'core:service:notifications:send', reason: 'Notify' },
        { capability: 'core:service:mail:send', reason: 'Send results' },
      ]),
      plugin('platform', {
        tier: 'C',
        requestedCapabilities: [
          { capability: 'app:routes', reason: 'Routes' },
          { capability: 'core:service:notifications:send', reason: 'Notify' },
        ],
      }),
      plugin('app', { requestedCapabilities: [{ capability: 'app:routes', reason: 'Routes' }] }),
    ])

    await new PluginBootService().boot()

    const platform = pluginRegistry.get('platform')
    assert.deepEqual(platform?.grantedCapabilities, [
      'app:routes',
      'core:service:notifications:send',
    ])
    assert.deepEqual(platform?.deploymentGrantedCoreCapabilities, [
      'core:service:notifications:send',
    ])
    assert.deepEqual(pluginRegistry.get('app')?.grantedCapabilities, ['app:routes'])
    assert.deepEqual(pluginRegistry.get('app')?.deploymentGrantedCoreCapabilities, [])

    const main = pluginRegistry.get('test-app')
    assert.equal(main?.status, 'active')
    assert.deepEqual(main?.grantedCapabilities, [
      'ui:design:global',
      'core:service:notifications:send',
      'core:service:mail:send',
    ])
    assert.deepEqual(main?.deploymentGrantedCoreCapabilities, ['core:service:notifications:send'])
  })

  test('a step skips the plugins quarantined by an earlier one', async ({ assert }) => {
    const gated = plugin(
      'gated',
      {
        tier: 'C',
        requiresEnterprise: true,
        requestedCapabilities: [{ capability: 'app:authz', reason: 'Authz' }],
        hooks: [{ hook: 'billing:invoice_paid', handler: 'onPaid' }],
      },
      { onPaid: () => {}, authzResolver: async () => ({ allow: true }) }
    )
    install([mainApp(), gated])

    const result = await new PluginBootService().boot()

    assert.lengthOf(result.quarantined, 1)
    assert.include(result.quarantined[0].error, 'unavailable on this deployment')
    assert.deepEqual(pluginRegistry.get('gated')?.grantedCapabilities, [])
    assert.isFalse(hookRegistry.hasAction('billing:invoice_paid'))
    assert.notExists(namespaceRegistry.getRegistration('gated.'))
  })

  test('a manifest hook declared tenantless skips the tenant check', async ({ assert }) => {
    const ran: string[] = []
    const record =
      (name: string) =>
      (value: unknown): unknown => {
        ran.push(name)
        return value
      }
    install([
      mainApp(),
      plugin(
        'watcher',
        {
          requestedCapabilities: [{ capability: 'ui:filter:nav', reason: 'Navigation' }],
          hooks: [
            { hook: 'team:created', handler: 'strictAction' },
            { hook: 'team:created', handler: 'openAction', tenantless: true },
            { hook: 'ui:user:menu', handler: 'strictFilter' },
            { hook: 'ui:user:menu', handler: 'openFilter', tenantless: true },
          ],
        },
        {
          strictAction: record('strictAction'),
          openAction: record('openAction'),
          strictFilter: record('strictFilter'),
          openFilter: record('openFilter'),
        }
      ),
    ])
    await new PluginBootService().boot()
    ran.length = 0
    hookRegistry.setTenantGate(async () => new Set())

    await hookRegistry.doAction('team:created', { tenantId: 7 })
    await hookRegistry.applyFilters('ui:user:menu', [], { tenantId: 7 })

    assert.deepEqual(ran, ['openAction', 'openFilter'])
  }).teardown(() => hookRegistry.setTenantGate(null))

  test('a throwing register() quarantines the plugin and mounts none of its routes', async ({
    assert,
  }) => {
    const routesCapability = { capability: 'app:routes', reason: 'Routes' } as const
    install([
      mainApp(),
      plugin(
        'broken',
        { requestedCapabilities: [routesCapability] },
        {
          register: async (context: unknown) => {
            const { routes, hooks } = context as {
              routes: { get: (path: string, handler: () => void) => Promise<void> }
              hooks: { registerAction: (hook: string, handler: () => void) => void }
            }
            await routes.get('/items', () => {})
            hooks.registerAction('team:created', () => {})
            throw new Error('register failure')
          },
        }
      ),
      plugin('healthy', { requestedCapabilities: [routesCapability] }, { register: () => {} }),
    ])
    const service = new PluginBootService()
    await service.boot()

    const { mounted, warnings } = await service.mountRoutes()

    assert.equal(mounted, 1)
    assert.deepEqual(warnings, ['Route mount warning for broken: register failure'])
    assert.equal(pluginRegistry.get('broken')?.status, 'quarantined')
    assert.equal(pluginRegistry.get('healthy')?.status, 'active')
    assert.isFalse(hookRegistry.hasAction('team:created'))
    assert.lengthOf(pluginRouteMounter.getAllRoutes(), 0)
  })

  test('app:boot reaches the listeners added in register() and reports mount quarantines', async ({
    assert,
  }) => {
    const routesCapability = { capability: 'app:routes', reason: 'Routes' } as const
    const received: unknown[] = []
    install([
      mainApp(),
      plugin(
        'listener',
        { requestedCapabilities: [routesCapability] },
        {
          register: (context: unknown) => {
            const { hooks } = context as ServerPluginContext
            hooks.registerAction('app:boot', (payload) => {
              received.push(payload)
            })
          },
        }
      ),
      plugin(
        'broken',
        { requestedCapabilities: [routesCapability] },
        {
          register: () => {
            throw new Error('register failure')
          },
        }
      ),
    ])
    const service = new PluginBootService()
    await service.boot()
    await service.mountRoutes()

    await service.emitAppBoot()

    assert.deepEqual(received, [
      {
        active: ['test-app', 'listener'],
        quarantined: [{ pluginId: 'broken', error: 'register failure' }],
      },
    ])
  })

  test('a declared table that is not tenant-scoped stops the boot in production', async ({
    assert,
  }) => {
    sandbox.stub(process.env, 'NODE_ENV').value('production')
    install([
      mainApp(),
      plugin('ghost', { tables: [{ name: 'plugin_ghost_items', hasTenantId: true }] }),
    ])

    await assert.rejects(
      () => new PluginBootService().boot(),
      /\[ghost\] Table "plugin_ghost_items" does not exist/
    )
  })

  test('a declared table that is not tenant-scoped is only reported outside production', async ({
    assert,
  }) => {
    install([
      mainApp(),
      plugin('ghost', { tables: [{ name: 'plugin_ghost_items', hasTenantId: true }] }),
    ])

    const result = await new PluginBootService().boot()

    assert.isTrue(
      result.warnings.some((warning) =>
        warning.includes('Table "plugin_ghost_items" does not exist')
      )
    )
    assert.include(result.active, 'ghost')
  })

  test('keeps the jobs of a plugin and drops those of a quarantined one', async ({ assert }) => {
    install([
      mainApp(),
      jobPlugin('healthy', ['cleanup', 'digest'], ['app:routes', 'app:jobs']),
      jobPlugin('other', ['cleanup'], ['app:routes', 'app:jobs']),
      jobPlugin('duplicate', ['cleanup', 'cleanup'], ['app:routes', 'app:jobs']),
      jobPlugin('undeclared', ['cleanup'], ['app:routes']),
    ])
    const service = new PluginBootService()
    await service.boot()

    const { warnings } = await service.mountRoutes()

    assert.deepEqual(
      pluginJobRegistry.list().map(({ pluginId, name }) => `${pluginId} ${name}`),
      ['healthy cleanup', 'healthy digest', 'other cleanup']
    )
    assert.deepEqual(warnings, [
      'Route mount warning for duplicate: Plugin "duplicate" registered the job "cleanup" twice',
      'Route mount warning for undeclared: Plugin "undeclared" does not have capability "app:jobs"',
    ])
    assert.equal(pluginRegistry.get('duplicate')?.status, 'quarantined')
    assert.equal(pluginRegistry.get('undeclared')?.status, 'quarantined')
  })

  test('gives platformDb only to the Tier C plugins granted core:db:platform', async ({
    assert,
  }) => {
    const received: Record<string, unknown> = {}
    const platformPlugin = (pluginId: string, capabilities: PluginCapability[]): TestPlugin =>
      plugin(
        pluginId,
        {
          tier: 'C',
          requestedCapabilities: capabilities.map((capability) => ({ capability, reason: 'Test' })),
        },
        {
          register: (context: unknown) => {
            const { platformDb, core } = context as ServerPluginContext
            received[pluginId] = platformDb
            received[`${pluginId} core`] = core
          },
        }
      )
    install([
      mainApp(),
      platformPlugin('granted', ['app:routes', 'core:db:platform']),
      platformPlugin('ungranted', ['app:routes']),
    ])
    const service = new PluginBootService()
    await service.boot()

    await service.mountRoutes()

    assert.isFunction((received.granted as { transaction?: unknown } | null)?.transaction)
    assert.isNull(received.ungranted)
    // Not a facade: without one, core stays null
    assert.isNull(received['granted core'])
  })

  test('gives mail only to the Tier C plugins granted core:service:mail:send', async ({
    assert,
  }) => {
    const received: Record<string, unknown> = {}
    const mailPlugin = (
      pluginId: string,
      tier: PluginManifest['tier'],
      capabilities: PluginCapability[]
    ): TestPlugin =>
      plugin(
        pluginId,
        {
          tier,
          requestedCapabilities: capabilities.map((capability) => ({ capability, reason: 'Test' })),
        },
        {
          register: (context: unknown) => {
            received[pluginId] = (context as ServerPluginContext).mail
          },
        }
      )
    install([
      mainApp(),
      mailPlugin('granted', 'C', ['app:routes', 'core:service:mail:send']),
      mailPlugin('ungranted', 'C', ['app:routes']),
      mailPlugin('tier-b', 'B', ['app:routes', 'core:service:mail:send']),
    ])
    const service = new PluginBootService()
    await service.boot()

    await service.mountRoutes()

    assert.isFunction((received.granted as { send?: unknown } | null)?.send)
    assert.isNull(received.ungranted)
    // The registry refuses a Tier B plugin that requests it: the plugin never loads
    assert.isUndefined(pluginRegistry.get('tier-b'))
    assert.notProperty(received, 'tier-b')
  })

  test('gives mailContacts only to the Tier C plugins granted core:service:mail:contacts', async ({
    assert,
  }) => {
    const received: Record<string, unknown> = {}
    const contactsPlugin = (
      pluginId: string,
      tier: PluginManifest['tier'],
      capabilities: PluginCapability[]
    ): TestPlugin =>
      plugin(
        pluginId,
        {
          tier,
          requestedCapabilities: capabilities.map((capability) => ({ capability, reason: 'Test' })),
        },
        {
          register: (context: unknown) => {
            const { mail, mailContacts } = context as ServerPluginContext
            received[pluginId] = { mail, mailContacts }
          },
        }
      )
    install([
      mainApp(),
      contactsPlugin('granted', 'C', ['app:routes', 'core:service:mail:contacts']),
      contactsPlugin('ungranted', 'C', ['app:routes', 'core:service:mail:send']),
      contactsPlugin('tier-b', 'B', ['app:routes', 'core:service:mail:contacts']),
    ])
    const service = new PluginBootService()
    await service.boot()

    await service.mountRoutes()

    const granted = received.granted as Pick<ServerPluginContext, 'mail' | 'mailContacts'>
    assert.isFunction(granted.mailContacts?.add)
    assert.isFunction(granted.mailContacts?.parseNotices)
    // Each capability gives its own service
    assert.isNull(granted.mail)
    const ungranted = received.ungranted as Pick<ServerPluginContext, 'mail' | 'mailContacts'>
    assert.isNull(ungranted.mailContacts)
    assert.isFunction(ungranted.mail?.send)
    // The registry refuses a Tier B plugin that requests it: the plugin never loads
    assert.isUndefined(pluginRegistry.get('tier-b'))
    assert.notProperty(received, 'tier-b')
  })
})
