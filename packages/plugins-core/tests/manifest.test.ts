import { describe, it, expect } from 'vitest'
import {
  isGlobalPluginTable,
  validatePluginManifest,
  type PluginManifest,
} from '../src/types/manifest.js'
import { PluginRegistry } from '../src/registry/plugin_registry.js'

describe('validatePluginManifest', () => {
  const createBaseManifest = (overrides: Partial<PluginManifest> = {}): PluginManifest => ({
    pluginId: 'test-plugin',
    packageName: '@plugins/test',
    version: '1.0.0',
    tier: 'A',
    requestedCapabilities: [],
    ...overrides,
  })

  describe('basic validation', () => {
    it('validates a minimal valid manifest', () => {
      const manifest = createBaseManifest()

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(true)
      expect(result.errors).toHaveLength(0)
    })

    it('requires pluginId', () => {
      const manifest = createBaseManifest({ pluginId: '' })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('pluginId'))).toBe(true)
    })

    it('requires packageName', () => {
      const manifest = createBaseManifest({ packageName: '' })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('packageName'))).toBe(true)
    })

    it('requires version', () => {
      const manifest = createBaseManifest({ version: '' })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('version'))).toBe(true)
    })
  })

  describe('plugin identity', () => {
    it.each(['../x', ':id', 'A B', 'Notes', 'notes.', '-notes', 'a--b', 'a/b'])(
      'rejects the plugin id "%s"',
      (pluginId) => {
        const result = validatePluginManifest(createBaseManifest({ pluginId }))

        expect(result.valid).toBe(false)
        expect(result.errors.some(e => e.startsWith('pluginId '))).toBe(true)
      }
    )

    it.each(['notes', 'nav-links', 'example_app', 'crm2'])('accepts the plugin id "%s"', (pluginId) => {
      expect(validatePluginManifest(createBaseManifest({ pluginId })).valid).toBe(true)
    })

    it.each(['B', 'main-app'] as const)('rejects a foreign authz namespace for tier %s', (tier) => {
      const manifest = createBaseManifest({
        tier,
        requestedCapabilities: [
          { capability: 'app:authz', reason: 'Authorize' },
          ...(tier === 'main-app'
            ? [{ capability: 'ui:design:global' as const, reason: 'Theme' }]
            : []),
        ],
      })

      const foreign = validatePluginManifest({ ...manifest, authzNamespace: 'wiki.' })
      expect(foreign.valid).toBe(false)
      expect(foreign.errors.some(e => e.includes('authzNamespace must be "test-plugin."'))).toBe(true)

      expect(validatePluginManifest({ ...manifest, authzNamespace: 'test-plugin.' }).valid).toBe(true)
    })
  })

  describe('malformed input', () => {
    const validateRaw = (overrides: Record<string, unknown>): ReturnType<typeof validatePluginManifest> =>
      validatePluginManifest(createBaseManifest({ tier: 'B', ...overrides } as Partial<PluginManifest>))

    it.each([
      ['null capability entry', { requestedCapabilities: [null] }],
      ['capability entry without id', { requestedCapabilities: [{ reason: 'x' }] }],
      ['non-array capabilities', { requestedCapabilities: 'app:routes' }],
      ['purchasables with a null capability entry', {
        requestedCapabilities: [null],
        purchasables: [{ sku: 'a', displayName: 'A' }],
      }],
      ['non-array tables', { tables: {} }],
      ['table without name', { tables: [{ hasTenantId: true }] }],
      ['null table', { tables: [null] }],
      ['non-array globalTables', { tier: 'main-app', globalTables: 5, tables: [] }],
      ['non-array definedHooks', { tier: 'C', definedHooks: { length: 1 } }],
      ['fractional schemaVersion', { migrations: { dir: './migrations', schemaVersion: 1.5 } }],
      ['NaN schemaVersion', { migrations: { dir: './migrations', schemaVersion: NaN } }],
      ['migrations.dir outside the package', { migrations: { dir: '../../elsewhere', schemaVersion: 1 } }],
      ['nested .. in migrations.dir', { migrations: { dir: './a/../../b', schemaVersion: 1 } }],
      ['absolute migrations.dir', { migrations: { dir: '/etc', schemaVersion: 1 } }],
      ['non-array hooks', { hooks: {} }],
      ['null hook', { hooks: [null] }],
      ['hook without name', { hooks: [{ handler: 'run' }] }],
      ['non-string handler', { hooks: [{ hook: 'auth:registered', handler: 1 }] }],
      ['non-boolean tenantless', { hooks: [{ hook: 'auth:registered', handler: 'run', tenantless: 'yes' }] }],
      ['non-finite priority', { hooks: [{ hook: 'auth:registered', handler: 'run', priority: '1' }] }],
    ])('reports %s without throwing', (_name, overrides) => {
      const result = validateRaw(overrides)

      expect(result.valid).toBe(false)
      expect(result.errors.length).toBeGreaterThan(0)
    })

    it('reports a manifest that is not an object', () => {
      expect(validatePluginManifest(null as unknown as PluginManifest).valid).toBe(false)
    })

    it('makes PluginRegistry.register return the validation errors', () => {
      const manifest = createBaseManifest({ requestedCapabilities: undefined })

      const result = new PluginRegistry().register(manifest)

      expect(result.success).toBe(false)
      expect(result.errors).toContain('requestedCapabilities must be an array')
    })
  })

  describe('hook warnings', () => {
    it.each([
      ['ui:nav:admin', 'ui:filter:nav'],
      ['ui:user:menu', 'ui:filter:nav'],
      ['nav:items', 'ui:filter:nav'],
      ['dashboard:widgets', 'ui:filter:dashboard'],
    ] as const)('warns when %s is registered without %s', (hook, capability) => {
      const hooks = [{ hook, handler: 'run' }]

      const missing = validatePluginManifest(createBaseManifest({ hooks }))
      expect(missing.valid).toBe(true)
      expect(missing.warnings).toHaveLength(1)
      expect(missing.warnings[0]).toContain(capability)

      const declared = validatePluginManifest(
        createBaseManifest({ hooks, requestedCapabilities: [{ capability, reason: 'x' }] })
      )
      expect(declared.warnings).toEqual([])
    })

    it('warns about a hook without handler', () => {
      const hooks = [{ hook: 'auth:registered' }] as unknown as PluginManifest['hooks']

      const result = validatePluginManifest(createBaseManifest({ hooks }))

      expect(result.valid).toBe(true)
      expect(result.warnings[0]).toContain('no handler')
    })
  })

  describe('tier validation', () => {
    it('accepts tier A', () => {
      const manifest = createBaseManifest({ tier: 'A' })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(true)
    })

    it('accepts tier B', () => {
      const manifest = createBaseManifest({ tier: 'B' })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(true)
    })

    it('accepts tier C', () => {
      const manifest = createBaseManifest({ tier: 'C' })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(true)
    })

    it('accepts tier main-app', () => {
      const manifest = createBaseManifest({
        tier: 'main-app',
        requestedCapabilities: [
          { capability: 'ui:design:global', reason: 'Global theme' },
        ],
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(true)
    })

    it('rejects invalid tier', () => {
      const manifest = createBaseManifest({ tier: 'D' as 'A' })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('tier must be'))).toBe(true)
    })
  })

  describe('authTokens validation', () => {
    it('accepts authTokens with valid kinds and scopes', () => {
      const manifest = createBaseManifest({
        authTokens: {
          kinds: [
            {
              id: 'integration',
              title: 'Integration tokens',
              description: 'Tokens for external integrations',
              scopes: [
                { id: 'mcp:read', label: 'Read', defaultChecked: true },
                { id: 'mcp:write', label: 'Write' },
              ],
            },
          ],
        },
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(true)
    })

    it('accepts a boolean required flag on a scope and rejects any other value', () => {
      const scope: Record<string, unknown> = { id: 'mcp:read', label: 'Read', required: true }
      const manifest = createBaseManifest({
        authTokens: {
          kinds: [{ id: 'integration', title: 'Integration tokens', scopes: [scope as never] }],
        },
      })

      expect(validatePluginManifest(manifest).valid).toBe(true)

      scope.required = 'yes'
      const result = validatePluginManifest(manifest)
      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('required must be a boolean'))).toBe(true)
    })

    it('accepts translation keys on a scope label and description and rejects malformed ones', () => {
      const scope: Record<string, unknown> = {
        id: 'notes:read',
        label: 'Read your notes',
        labelKey: { namespace: 'notes', key: 'scopes.read' },
        description: 'List and open notes',
        descriptionKey: { namespace: 'notes', key: 'scopes.readDescription' },
      }
      const manifest = createBaseManifest({
        authTokens: {
          kinds: [{ id: 'integration', title: 'Integration tokens', scopes: [scope as never] }],
        },
      })

      expect(validatePluginManifest(manifest).valid).toBe(true)

      for (const value of ['scopes.read', { namespace: 'notes' }, { namespace: '', key: 'k' }, null]) {
        for (const field of ['labelKey', 'descriptionKey']) {
          const result = validatePluginManifest(
            createBaseManifest({
              authTokens: {
                kinds: [
                  {
                    id: 'integration',
                    title: 'Integration tokens',
                    scopes: [{ ...scope, [field]: value } as never],
                  },
                ],
              },
            })
          )
          expect(result.valid).toBe(false)
          expect(result.errors).toContain(
            `authTokens.kinds[].scopes[].${field} must be { namespace, key } with non-empty strings if provided`
          )
        }
      }
    })

    it('accepts a kind page that is an app path and rejects any other value', () => {
      const kind: Record<string, unknown> = {
        id: 'integration',
        title: 'Integration tokens',
        page: '/dashboard/integrations',
        scopes: [{ id: 'mcp:read', label: 'Read' }],
      }
      const manifest = createBaseManifest({ authTokens: { kinds: [kind as never] } })

      expect(validatePluginManifest(manifest).valid).toBe(true)

      for (const page of ['dashboard/integrations', 'https://example.com/x', '//example.com', '', 42]) {
        kind.page = page
        const result = validatePluginManifest(manifest)
        expect(result.valid).toBe(false)
        expect(result.errors.some(e => e.includes('page must be an app path'))).toBe(true)
      }
    })

    it('rejects authTokens when kinds array is empty', () => {
      const manifest = createBaseManifest({
        authTokens: {
          kinds: [],
        },
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('authTokens.kinds must be a non-empty array'))).toBe(true)
    })

    it('rejects duplicate auth token kind IDs', () => {
      const manifest = createBaseManifest({
        authTokens: {
          kinds: [
            {
              id: 'integration',
              title: 'Integration tokens',
              scopes: [{ id: 'mcp:read', label: 'Read' }],
            },
            {
              id: 'integration',
              title: 'Duplicate',
              scopes: [{ id: 'mcp:write', label: 'Write' }],
            },
          ],
        },
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('duplicate id "integration"'))).toBe(true)
    })

    it('rejects duplicate scope IDs within a kind', () => {
      const manifest = createBaseManifest({
        authTokens: {
          kinds: [
            {
              id: 'integration',
              title: 'Integration tokens',
              scopes: [
                { id: 'mcp:read', label: 'Read' },
                { id: 'mcp:read', label: 'Read again' },
              ],
            },
          ],
        },
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('duplicate id "mcp:read"'))).toBe(true)
    })
  })

  describe('authTokens routes validation', () => {
    const withRoutes = (kind: Record<string, unknown>) =>
      validatePluginManifest(
        createBaseManifest({
          authTokens: {
            kinds: [
              {
                id: 'integration',
                title: 'Integration tokens',
                scopes: [{ id: 'items:read', label: 'Read' }],
                ...kind,
              },
            ],
          },
        } as Partial<PluginManifest>)
      )

    it('accepts routes on core and own plugin patterns, with Basic credentials', () => {
      const result = withRoutes({
        basicAuth: true,
        routes: [
          { method: 'GET', pattern: '/api/v1/notifications', scope: null },
          { method: 'GET', pattern: '/api/v1/apps/test-plugin/items/*', scope: 'items:read' },
          { method: 'GET', pattern: '/api/v1/tenants/:id', scope: 'items:read', tenantParam: 'id' },
        ],
      })

      expect(result.errors).toEqual([])
    })

    it('rejects an undeclared scope, another plugin route, a missing tenant param and a bad method', () => {
      const result = withRoutes({
        routes: [
          { method: 'GET', pattern: '/api/v1/notifications', scope: 'items:write' },
          { method: 'GET', pattern: '/api/v1/apps/other/items', scope: null },
          { method: 'GET', pattern: '/api/v1/tenants/:id', scope: null, tenantParam: 'tenantId' },
          { method: 'HEAD', pattern: '/api/v1/me', scope: null },
        ],
      })

      expect(result.errors).toEqual([
        'authTokens.kinds["integration"].routes pattern "/api/v1/notifications" names undeclared scope "items:write"',
        'authTokens.kinds["integration"].routes pattern "/api/v1/apps/other/items" belongs to another plugin',
        'authTokens.kinds["integration"].routes pattern "/api/v1/tenants/:id" has no parameter ":tenantId"',
        'authTokens.kinds["integration"].routes[].method must be one of GET, POST, PUT, PATCH, DELETE',
      ])
    })

    it('rejects admin routes', () => {
      const result = withRoutes({
        routes: [
          { method: 'GET', pattern: '/api/v1/admin', scope: null },
          { method: 'GET', pattern: '/api/v1/admin/users', scope: null },
          { method: 'GET', pattern: '/api/v1/administrators', scope: null },
        ],
      })

      expect(result.errors).toEqual([
        'authTokens.kinds["integration"].routes pattern "/api/v1/admin" is an admin route',
        'authTokens.kinds["integration"].routes pattern "/api/v1/admin/users" is an admin route',
      ])
    })

    it('rejects basicAuth without routes and empty routes', () => {
      expect(withRoutes({ basicAuth: true }).errors).toEqual([
        'authTokens.kinds["integration"].basicAuth requires routes',
      ])
      expect(withRoutes({ routes: [] }).errors).toEqual([
        'authTokens.kinds["integration"].routes must be a non-empty array if provided',
      ])
    })

    it('accepts wellKnown names on Tier C and main-app only, valid and unique', () => {
      const tierC = (wellKnown: unknown) =>
        validatePluginManifest(
          createBaseManifest({ tier: 'C', wellKnown } as Partial<PluginManifest>)
        ).errors

      expect(tierC(['oauth-protected-resource', 'security.txt'])).toEqual([])
      expect(tierC(['../etc', 'a', 'a'])).toEqual([
        'wellKnown name "../etc" is invalid. Expected lowercase letters/numbers with . or - separators',
        'wellKnown contains duplicate name "a"',
      ])
      expect(
        validatePluginManifest(
          createBaseManifest({
            tier: 'main-app',
            wellKnown: ['oauth-authorization-server'],
            requestedCapabilities: [{ capability: 'ui:design:global', reason: 'Theme' }],
          })
        ).errors
      ).toEqual([])
      expect(
        validatePluginManifest(createBaseManifest({ tier: 'B', wellKnown: ['doc'] })).errors
      ).toContain('Tier B plugins cannot declare wellKnown (Tier C and main-app only)')
    })

    it('lets an OAuth kind list the routes of another plugin, still not admin routes', () => {
      const result = withRoutes({
        issuer: 'oauth',
        routes: [
          { method: 'POST', pattern: '/api/v1/apps/mcp/mcp', scope: null },
          { method: 'GET', pattern: '/api/v1/admin/users', scope: null },
        ],
      })

      expect(result.errors).toEqual([
        'authTokens.kinds["integration"].routes pattern "/api/v1/admin/users" is an admin route',
      ])
    })

    it('rejects an OAuth kind without routes and an unknown issuer', () => {
      expect(withRoutes({ issuer: 'oauth' }).errors).toEqual([
        'authTokens.kinds["integration"].issuer "oauth" requires routes',
      ])
      expect(
        withRoutes({
          issuer: 'saml' as 'oauth',
          routes: [{ method: 'GET', pattern: '/api/v1/notifications', scope: null }],
        }).errors
      ).toEqual(['authTokens.kinds["integration"].issuer must be "oauth" if provided'])
    })
  })

  describe('tier A restrictions', () => {
    it('rejects routePrefix for tier A', () => {
      const manifest = createBaseManifest({
        tier: 'A',
        routePrefix: '/api/v1/apps/test',
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('Tier A plugins cannot have routePrefix'))).toBe(true)
    })

    it('rejects tables for tier A', () => {
      const manifest = createBaseManifest({
        tier: 'A',
        tables: [{ name: 'plugin_test_data', hasTenantId: true }],
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('Tier A plugins cannot have database tables'))).toBe(true)
    })

    it('rejects migrations for tier A', () => {
      const manifest = createBaseManifest({
        tier: 'A',
        migrations: { dir: 'migrations', schemaVersion: 1 },
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('Tier A plugins cannot have migrations'))).toBe(true)
    })

    it('rejects authzNamespace for tier A', () => {
      const manifest = createBaseManifest({
        tier: 'A',
        authzNamespace: 'test.',
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('Tier A plugins cannot have authzNamespace'))).toBe(true)
    })
  })

  describe('main-app tier validation', () => {
    it('requires ui:design:global capability', () => {
      const manifest = createBaseManifest({
        tier: 'main-app',
        requestedCapabilities: [], // Missing required capability
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('ui:design:global'))).toBe(true)
    })

    it('rejects routePrefix for main-app', () => {
      const manifest = createBaseManifest({
        tier: 'main-app',
        routePrefix: '/api/v1/apps/main',
        requestedCapabilities: [
          { capability: 'ui:design:global', reason: 'Theme' },
        ],
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('main-app tier cannot have routePrefix'))).toBe(true)
    })

    it('accepts tables for main-app with correct prefix', () => {
      const manifest = createBaseManifest({
        tier: 'main-app',
        pluginId: 'example_app',
        tables: [{ name: 'plugin_example_app_records', hasTenantId: true }],
        requestedCapabilities: [
          { capability: 'ui:design:global', reason: 'Theme' },
        ],
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(true)
    })

    it('rejects tables for main-app with wrong prefix', () => {
      const manifest = createBaseManifest({
        tier: 'main-app',
        pluginId: 'example_app',
        tables: [{ name: 'wrong_prefix_table', hasTenantId: true }],
        requestedCapabilities: [
          { capability: 'ui:design:global', reason: 'Theme' },
        ],
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('prefixed with "plugin_example_app_"'))).toBe(true)
    })

    it('accepts migrations for main-app', () => {
      const manifest = createBaseManifest({
        tier: 'main-app',
        migrations: { dir: './migrations', schemaVersion: 1 },
        requestedCapabilities: [
          { capability: 'ui:design:global', reason: 'Theme' },
        ],
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(true)
    })

    it('accepts authzNamespace for main-app', () => {
      const manifest = createBaseManifest({
        tier: 'main-app',
        pluginId: 'example_app',
        authzNamespace: 'example_app.',
        requestedCapabilities: [
          { capability: 'ui:design:global', reason: 'Theme' },
        ],
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(true)
    })

    it('accepts valid main-app manifest', () => {
      const manifest: PluginManifest = {
        pluginId: 'example_app',
        packageName: '@plugins/example_app',
        version: '1.0.0',
        tier: 'main-app',
        displayName: 'Example App',
        requestedCapabilities: [
          { capability: 'ui:design:global', reason: 'Theme ownership' },
          { capability: 'ui:nav:baseline', reason: 'Baseline navigation' },
        ],
      }

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(true)
      expect(result.errors).toHaveLength(0)
    })

    it('accepts full main-app manifest with tables, migrations, and authzNamespace', () => {
      const manifest: PluginManifest = {
        pluginId: 'example_app',
        packageName: '@plugins/example_app',
        version: '1.0.0',
        tier: 'main-app',
        displayName: 'Example App',
        authzNamespace: 'example_app.',
        migrations: { dir: './database/migrations', schemaVersion: 1 },
        tables: [
          { name: 'plugin_example_app_records', hasTenantId: true },
          { name: 'plugin_example_app_record_types', hasTenantId: false },
        ],
        globalTables: ['plugin_example_app_record_types'],
        requestedCapabilities: [
          { capability: 'ui:design:global', reason: 'Theme ownership' },
          { capability: 'ui:nav:baseline', reason: 'Baseline navigation' },
          { capability: 'app:routes', reason: 'API routes' },
        ],
      }

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(true)
      expect(result.errors).toHaveLength(0)
    })

    const DESIGN_CAPABILITY = { capability: 'ui:design:global' as const, reason: 'Theme' }

    it('accepts every Tier C capability and Tier C feature on main-app', () => {
      const result = validatePluginManifest(
        createBaseManifest({
          tier: 'main-app',
          definedHooks: ['test-plugin:result.sent'],
          definedFilters: ['test-plugin:result.render'],
          requestedCapabilities: [
            DESIGN_CAPABILITY,
            { capability: 'core:service:mail:send', reason: 'Send results' },
            { capability: 'core:service:mail:contacts', reason: 'Sync leads' },
            { capability: 'core:service:users:read', reason: 'Resolve users' },
            { capability: 'core:service:resources:read', reason: 'Resolve resources' },
            { capability: 'core:service:permissions:manage', reason: 'Manage abilities' },
            { capability: 'core:service:notifications:send', reason: 'Notify members' },
            { capability: 'core:hooks:define', reason: 'Dispatch own hooks' },
            { capability: 'core:entity:fk:users', reason: 'Reference users' },
            { capability: 'core:db:platform', reason: 'Platform tables' },
            { capability: 'core:auth-tokens:issue', reason: 'OAuth tokens' },
          ],
        })
      )

      expect(result.errors).toEqual([])
    })

    it('requires core:hooks:define for definedHooks on main-app, as on Tier C', () => {
      const result = validatePluginManifest(
        createBaseManifest({
          tier: 'main-app',
          definedHooks: ['test-plugin:result.sent'],
          requestedCapabilities: [DESIGN_CAPABILITY],
        })
      )

      expect(result.errors).toEqual([
        'definedHooks/definedFilters require the "core:hooks:define" capability in requestedCapabilities.',
      ])
    })

    it('rejects enterprise requirements on main-app', () => {
      const result = validatePluginManifest(
        createBaseManifest({
          tier: 'main-app',
          requiresEnterprise: true,
          requiredEnterpriseFeatures: ['audit_export_sinks'],
          requestedCapabilities: [DESIGN_CAPABILITY],
        })
      )

      expect(result.errors).toEqual([
        'main-app plugins cannot declare requiresEnterprise',
        'main-app plugins cannot declare requiredEnterpriseFeatures',
      ])
    })
  })

  describe('tier B validation', () => {
    it('validates route prefix format', () => {
      const manifest = createBaseManifest({
        tier: 'B',
        pluginId: 'test',
        routePrefix: '/api/v1/other', // Wrong prefix
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('routePrefix must be exactly'))).toBe(true)
    })

    it('accepts correct route prefix', () => {
      const manifest = createBaseManifest({
        tier: 'B',
        pluginId: 'test',
        routePrefix: '/api/v1/apps/test',
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(true)
    })

    it('accepts route prefix subpath', () => {
      const manifest = createBaseManifest({
        tier: 'B',
        pluginId: 'test',
        routePrefix: '/api/v1/apps/test/v2',
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(true)
    })

    it('validates table name prefix', () => {
      const manifest = createBaseManifest({
        tier: 'B',
        pluginId: 'test',
        tables: [{ name: 'wrong_prefix_table', hasTenantId: true }],
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('prefixed with "plugin_test_"'))).toBe(true)
    })

    it('requires hasTenantId on tables', () => {
      const manifest = createBaseManifest({
        tier: 'B',
        pluginId: 'test',
        tables: [{ name: 'plugin_test_data', hasTenantId: false as true }],
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('hasTenantId: true'))).toBe(true)
    })

    it('ignores globalTables: a table listed there still needs hasTenantId', () => {
      const manifest = createBaseManifest({
        tier: 'B',
        pluginId: 'test',
        tables: [{ name: 'plugin_test_data', hasTenantId: false as true }],
        globalTables: ['plugin_test_data'],
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('hasTenantId: true'))).toBe(true)
    })

    it('requires app:authz capability for authzNamespace', () => {
      const manifest = createBaseManifest({
        tier: 'B',
        pluginId: 'test',
        authzNamespace: 'test.',
        requestedCapabilities: [], // Missing app:authz
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('app:authz'))).toBe(true)
    })
  })

  describe('tier C validation', () => {
    it('rejects authzNamespace because it is derived', () => {
      const manifest = createBaseManifest({
        tier: 'C',
        authzNamespace: 'collab.',
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('cannot set authzNamespace'))).toBe(true)
    })

    it('requires core:hooks:define when definedHooks are present', () => {
      const manifest = createBaseManifest({
        tier: 'C',
        definedHooks: ['collab:comment.created'],
        requestedCapabilities: [],
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('core:hooks:define'))).toBe(true)
    })

    it('validates definedHooks namespace prefix', () => {
      const manifest = createBaseManifest({
        tier: 'C',
        definedHooks: ['other:comment.created'],
        requestedCapabilities: [{ capability: 'core:hooks:define', reason: 'Dispatch own hooks' }],
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('must be prefixed with "test-plugin:"'))).toBe(true)
    })

    it('rejects requiredEnterpriseFeatures when requiresEnterprise is not true', () => {
      const manifest = createBaseManifest({
        tier: 'C',
        requiredEnterpriseFeatures: ['audit_export_sinks'],
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('requiredEnterpriseFeatures can only'))).toBe(true)
    })

    it('accepts valid Tier C manifest', () => {
      const manifest = createBaseManifest({
        pluginId: 'collab',
        tier: 'C',
        requiresEnterprise: true,
        requiredEnterpriseFeatures: ['audit_export_sinks'],
        definedHooks: ['collab:comment.created'],
        definedFilters: ['collab:comment.render'],
        requestedCapabilities: [
          { capability: 'app:routes', reason: 'Expose API routes' },
          { capability: 'core:hooks:define', reason: 'Dispatch collab hooks' },
          { capability: 'core:service:users:read', reason: 'Resolve mentions' },
        ],
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(true)
      expect(result.errors).toHaveLength(0)
    })
  })

  describe('platform tables', () => {
    const PLATFORM_TABLE = { name: 'plugin_test-plugin_clients', scope: 'platform' as const }
    const PLATFORM_CAPABILITY = { capability: 'core:db:platform' as const, reason: 'OAuth clients' }

    it('accepts a platform table in a Tier C plugin with core:db:platform', () => {
      const result = validatePluginManifest(
        createBaseManifest({
          tier: 'C',
          tables: [{ name: 'plugin_test-plugin_items', hasTenantId: true }, PLATFORM_TABLE],
          requestedCapabilities: [PLATFORM_CAPABILITY],
        })
      )

      expect(result.errors).toEqual([])
    })

    it('requires core:db:platform in a Tier C plugin', () => {
      const result = validatePluginManifest(
        createBaseManifest({ tier: 'C', tables: [PLATFORM_TABLE] })
      )

      expect(result.errors).toEqual([
        'Platform tables require the "core:db:platform" capability in requestedCapabilities.',
      ])
    })

    it('accepts a platform table in a main-app plugin with core:db:platform', () => {
      const result = validatePluginManifest(
        createBaseManifest({
          tier: 'main-app',
          tables: [PLATFORM_TABLE],
          requestedCapabilities: [
            { capability: 'ui:design:global', reason: 'Theme' },
            PLATFORM_CAPABILITY,
          ],
        })
      )

      expect(result.errors).toEqual([])
    })

    it('requires core:db:platform in a main-app plugin', () => {
      const result = validatePluginManifest(
        createBaseManifest({
          tier: 'main-app',
          tables: [PLATFORM_TABLE],
          requestedCapabilities: [{ capability: 'ui:design:global', reason: 'Theme' }],
        })
      )

      expect(result.errors).toEqual([
        'Platform tables require the "core:db:platform" capability in requestedCapabilities.',
      ])
    })

    it('rejects a platform table in a Tier B plugin', () => {
      const result = validatePluginManifest(
        createBaseManifest({ tier: 'B', tables: [PLATFORM_TABLE] })
      )

      expect(result.errors).toEqual([
        'Table "plugin_test-plugin_clients": only Tier C and main-app plugins can declare scope "platform"',
      ])
    })

    it('rejects a platform table in a Tier A plugin', () => {
      const result = validatePluginManifest(createBaseManifest({ tables: [PLATFORM_TABLE] }))

      expect(result.errors).toEqual(['Tier A plugins cannot have database tables'])
    })

    it('rejects core:db:platform outside Tier C and main-app', () => {
      const result = validatePluginManifest(
        createBaseManifest({ tier: 'B', requestedCapabilities: [PLATFORM_CAPABILITY] })
      )

      expect(result.errors).toEqual([
        'Only Tier C and main-app plugins can request core:* capabilities. Found: core:db:platform',
      ])
    })

    it('rejects hasTenantId on a platform table', () => {
      const result = validatePluginManifest(
        createBaseManifest({
          tier: 'C',
          tables: [{ ...PLATFORM_TABLE, hasTenantId: true } as unknown as typeof PLATFORM_TABLE],
          requestedCapabilities: [PLATFORM_CAPABILITY],
        })
      )

      expect(result.errors).toEqual([
        'Table "plugin_test-plugin_clients" has scope "platform" and cannot declare hasTenantId',
      ])
    })

    it.each([
      ['C', [PLATFORM_CAPABILITY]],
      ['main-app', [{ capability: 'ui:design:global' as const, reason: 'Theme' }, PLATFORM_CAPABILITY]],
    ] as const)(
      'rejects a platform table listed in globalTables on tier %s',
      (tier, requestedCapabilities) => {
        const result = validatePluginManifest(
          createBaseManifest({
            tier,
            tables: [PLATFORM_TABLE],
            globalTables: [PLATFORM_TABLE.name],
            requestedCapabilities: [...requestedCapabilities],
          })
        )

        expect(result.errors).toEqual([
          'Table "plugin_test-plugin_clients" has scope "platform" and cannot be listed in globalTables',
        ])
      }
    )

    it('rejects an unknown scope', () => {
      const result = validatePluginManifest(
        createBaseManifest({
          tier: 'C',
          tables: [{ name: 'plugin_test-plugin_items', scope: 'global' } as never],
        })
      )

      expect(result.errors).toEqual([
        'Table "plugin_test-plugin_items": scope must be "tenant" or "platform"',
      ])
    })

    it('accepts scope "tenant" on a tenant table', () => {
      const result = validatePluginManifest(
        createBaseManifest({
          tier: 'B',
          tables: [{ name: 'plugin_test-plugin_items', scope: 'tenant', hasTenantId: true }],
        })
      )

      expect(result.errors).toEqual([])
    })
  })

  describe('accessControl validation', () => {
    it('accepts valid accessControl with admin role', () => {
      const manifest = createBaseManifest({
        accessControl: { requiredRole: 'admin' },
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(true)
    })

    it('accepts valid accessControl with user role', () => {
      const manifest = createBaseManifest({
        accessControl: { requiredRole: 'user' },
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(true)
    })

    it('accepts valid accessControl with guest role', () => {
      const manifest = createBaseManifest({
        accessControl: { requiredRole: 'guest' },
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(true)
    })

    it('accepts empty accessControl object', () => {
      const manifest = createBaseManifest({
        accessControl: {},
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(true)
    })

    it('accepts manifest without accessControl', () => {
      const manifest = createBaseManifest()

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(true)
    })

    it('rejects invalid requiredRole value', () => {
      const manifest = createBaseManifest({
        accessControl: { requiredRole: 'superadmin' as 'admin' },
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('accessControl.requiredRole must be one of'))).toBe(true)
      expect(result.errors.some(e => e.includes('superadmin'))).toBe(true)
    })

    it('rejects non-object accessControl', () => {
      const manifest = createBaseManifest({
        accessControl: 'admin' as unknown as { requiredRole: 'admin' },
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('accessControl must be a plain object'))).toBe(true)
    })

    it('rejects null accessControl', () => {
      const manifest = createBaseManifest({
        accessControl: null as unknown as { requiredRole: 'admin' },
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('accessControl must be a plain object'))).toBe(true)
    })

    it('rejects array accessControl', () => {
      const manifest = createBaseManifest({
        accessControl: [] as unknown as { requiredRole: 'admin' },
      })

      const result = validatePluginManifest(manifest)

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('accessControl must be a plain object'))).toBe(true)
    })
  })
  describe('purchasables', () => {
    const purchaseCapability = { capability: 'app:billing:purchase', reason: 'Sell credit packs' }
    const createSellerManifest = (overrides: Partial<PluginManifest> = {}): PluginManifest =>
      createBaseManifest({
        tier: 'B',
        requestedCapabilities: [purchaseCapability],
        purchasables: [{ sku: 'credits-500', displayName: '500 credits' }],
        ...overrides,
      })

    it('accepts declared purchasables with the purchase capability', () => {
      const result = validatePluginManifest(
        createSellerManifest({
          purchasables: [
            { sku: 'credits-500', displayName: '500 credits', description: 'One-off pack' },
            { sku: 'credits_2.000', displayName: '2000 credits' },
          ],
        })
      )

      expect(result.errors).toEqual([])
      expect(result.valid).toBe(true)
    })

    it('requires the app:billing:purchase capability', () => {
      const result = validatePluginManifest(createSellerManifest({ requestedCapabilities: [] }))

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('"app:billing:purchase"'))).toBe(true)
    })

    it('rejects purchasables on Tier A plugins', () => {
      const result = validatePluginManifest(createSellerManifest({ tier: 'A' }))

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('Tier A plugins cannot declare purchasables'))).toBe(true)
    })

    it('rejects a non-array purchasables value', () => {
      const result = validatePluginManifest(
        createSellerManifest({ purchasables: {} as unknown as PluginManifest['purchasables'] })
      )

      expect(result.valid).toBe(false)
      expect(result.errors).toContain('purchasables must be an array')
    })

    it('rejects invalid and overlong SKUs', () => {
      const result = validatePluginManifest(
        createSellerManifest({
          purchasables: [
            { sku: 'Credits 500', displayName: 'Upper case and space' },
            { sku: 'a'.repeat(65), displayName: 'Too long' },
          ],
        })
      )

      expect(result.valid).toBe(false)
      expect(result.errors.filter(e => e.includes('is invalid'))).toHaveLength(2)
    })

    it('rejects duplicate SKUs', () => {
      const result = validatePluginManifest(
        createSellerManifest({
          purchasables: [
            { sku: 'credits-500', displayName: 'A' },
            { sku: 'credits-500', displayName: 'B' },
          ],
        })
      )

      expect(result.valid).toBe(false)
      expect(result.errors).toContain('purchasables contains duplicate sku "credits-500"')
    })

    it('requires displayName and a string description', () => {
      const result = validatePluginManifest(
        createSellerManifest({
          purchasables: [
            { sku: 'credits-500', displayName: ' ', description: 42 as unknown as string },
          ],
        })
      )

      expect(result.valid).toBe(false)
      expect(result.errors.some(e => e.includes('displayName is required'))).toBe(true)
      expect(result.errors.some(e => e.includes('description must be a string'))).toBe(true)
    })
  })

  describe('Tier C fields on tiers A and B', () => {
    it.each([
      ['A', 'Tier A'],
      ['B', 'Tier B'],
    ] as const)('rejects them for tier %s', (tier, label) => {
      const { errors } = validatePluginManifest(
        createBaseManifest({
          tier,
          definedHooks: ['test-plugin:event'],
          definedFilters: ['test-plugin:filter'],
          requiresEnterprise: false,
          requiredEnterpriseFeatures: [],
        })
      )

      expect(errors).toEqual([
        `${label} plugins cannot declare definedHooks (Tier C and main-app only)`,
        `${label} plugins cannot declare definedFilters (Tier C and main-app only)`,
        `${label} plugins cannot declare requiresEnterprise`,
        `${label} plugins cannot declare requiredEnterpriseFeatures`,
      ])
    })
  })
})

describe('isGlobalPluginTable', () => {
  const table = 'plugin_test_items'

  it('honours globalTables for the main-app', () => {
    expect(
      isGlobalPluginTable({ tier: 'main-app', globalTables: [table] } as PluginManifest, table)
    ).toBe(true)
  })

  it.each(['A', 'B', 'C'] as const)('ignores globalTables for Tier %s', (tier) => {
    expect(isGlobalPluginTable({ tier, globalTables: [table] } as PluginManifest, table)).toBe(false)
  })

  it('is false for a table not listed, or a non-array globalTables', () => {
    expect(isGlobalPluginTable({ tier: 'main-app', globalTables: [] } as PluginManifest, table)).toBe(false)
    expect(
      isGlobalPluginTable({ tier: 'main-app', globalTables: table } as unknown as PluginManifest, table)
    ).toBe(false)
  })
})
