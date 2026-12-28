import { mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'

type AppPlugin = { id: string; packageName: string; clientEntrypoint: string; serverEntrypoint?: string }
type Manifest = { name: string; dependencies?: Record<string, string> }

const appPlugins = createRequire(import.meta.url)('../../app-plugins/index.cjs') as {
  hooks: { readPackage(pkg: Manifest, context: unknown, root: string): Manifest }
  readAppPlugins(root: string): AppPlugin[]
  generate(root: string): void
}

let root: string

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), JSON.stringify(value))
}

function readGenerated(): { loaderMap: string; buildDependsOn: string[] } {
  const turbo = JSON.parse(readFileSync(join(root, 'packages/app-plugins/turbo.json'), 'utf-8'))
  return {
    loaderMap: readFileSync(join(root, 'packages/config/plugins.app.ts'), 'utf-8'),
    buildDependsOn: turbo.tasks.build.dependsOn,
  }
}

/** A plugin package in plugins/<id>/ */
function addPlugin(id: string, exportsMap: Record<string, string>, manifest = {}): void {
  const packageName = `@plugins/${id}`
  writeJson(`plugins/${id}/package.json`, { name: packageName, exports: exportsMap })
  writeJson(`plugins/${id}/plugin.meta.json`, { pluginId: id, packageName, ...manifest })
}

/** What pnpm does with the hook: link the plugin into @saas/config */
function link(id: string): void {
  writeJson(`packages/config/node_modules/@plugins/${id}/package.json`, { name: `@plugins/${id}` })
}

function declare(value: unknown): void {
  writeJson('app-plugins.json', value)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'app-plugins-'))
  writeJson('packages/config/package.json', {
    name: '@saas/config',
    dependencies: { '@plugins/notes': 'workspace:*' },
  })
  mkdirSync(join(root, 'packages/app-plugins'), { recursive: true })
})

describe('app plugins without app-plugins.json', () => {
  it('declares no plugin and leaves @saas/config dependencies unchanged', () => {
    const pkg = { name: '@saas/config', dependencies: { '@plugins/notes': 'workspace:*' } }

    expect(appPlugins.readAppPlugins(root)).toEqual([])
    expect(appPlugins.hooks.readPackage(pkg, {}, root).dependencies).toEqual({
      '@plugins/notes': 'workspace:*',
    })
  })

  it('generates an empty loader map and no build dependency', () => {
    appPlugins.generate(root)

    const { loaderMap, buildDependsOn } = readGenerated()
    expect(loaderMap).toContain('export const APP_PLUGINS: Record<string, PluginConfig> = {\n}')
    expect(buildDependsOn).toEqual([])
  })

  it('leaves generated files that are already up to date untouched', () => {
    appPlugins.generate(root)
    const turboPath = join(root, 'packages/app-plugins/turbo.json')
    const past = new Date('2020-01-01T00:00:00Z')
    utimesSync(turboPath, past, past)

    appPlugins.generate(root)

    expect(statSync(turboPath).mtime).toEqual(past)
  })
})

describe('app plugins listed in app-plugins.json', () => {
  beforeEach(() => {
    addPlugin('webhooks', { '.': './dist/server.js', './client': './dist/client.js' })
    addPlugin('links', { '.': './dist/client.js', './server': './dist/server.js' })
    declare({ plugins: ['webhooks', 'links'] })
  })

  it('reads the entrypoints each package exports', () => {
    expect(appPlugins.readAppPlugins(root)).toEqual([
      { id: 'webhooks', packageName: '@plugins/webhooks', clientEntrypoint: '@plugins/webhooks/client' },
      {
        id: 'links',
        packageName: '@plugins/links',
        clientEntrypoint: '@plugins/links',
        serverEntrypoint: '@plugins/links/server',
      },
    ])
  })

  it('makes @saas/config depend on them, and no other package', () => {
    const config = appPlugins.hooks.readPackage(
      { name: '@saas/config', dependencies: { '@plugins/notes': 'workspace:*' } },
      {},
      root
    )
    const other = appPlugins.hooks.readPackage({ name: 'web', dependencies: {} }, {}, root)

    expect(config.dependencies).toEqual({
      '@plugins/notes': 'workspace:*',
      '@plugins/webhooks': 'workspace:*',
      '@plugins/links': 'workspace:*',
    })
    expect(other.dependencies).toEqual({})
  })

  it('generates a loader map with literal imports and builds them before @saas/config', () => {
    link('webhooks')
    link('links')
    appPlugins.generate(root)

    const { loaderMap, buildDependsOn } = readGenerated()
    expect(loaderMap).toContain('clientImport: () => import("@plugins/webhooks/client"),')
    expect(loaderMap).toContain('manifestImport: () => import("@plugins/webhooks/plugin.meta.json"),')
    expect(loaderMap).toContain('clientImport: () => import("@plugins/links"),')
    expect(loaderMap).toContain('serverEntrypoint: "@plugins/links/server",')
    expect(buildDependsOn).toEqual(['@plugins/webhooks#build', '@plugins/links#build'])
  })

  it('refuses to generate when pnpm did not link them (no .pnpmfile.cjs)', () => {
    expect(() => appPlugins.generate(root)).toThrow(/cannot resolve @plugins\/webhooks.*\.pnpmfile\.cjs/)
  })
})

describe('invalid app-plugins.json', () => {
  it.each([[{}], [{ plugins: 'webhooks' }], [{ plugins: ['../notes'] }], [{ plugins: [''] }]])(
    'rejects %j',
    (declaration) => {
      declare(declaration)
      expect(() => appPlugins.readAppPlugins(root)).toThrow(/must be an array of plugin IDs/)
    }
  )

  it('rejects a file that is not JSON, naming it', () => {
    writeFileSync(join(root, 'app-plugins.json'), '{ "plugins": ["webhooks", ] }')
    expect(() => appPlugins.readAppPlugins(root)).toThrow(/^app-plugins\.json is not valid JSON: /)
  })

  it('rejects a plugin listed twice', () => {
    addPlugin('webhooks', { './client': './dist/client.js' })
    declare({ plugins: ['webhooks', 'webhooks'] })
    expect(() => appPlugins.readAppPlugins(root)).toThrow(/"webhooks" is listed more than once/)
  })

  it('rejects a plugin that is not in plugins/<id>/', () => {
    declare({ plugins: ['webhooks'] })
    expect(() => appPlugins.readAppPlugins(root)).toThrow(/plugins\/webhooks\/package.json not found/)
  })

  it('rejects a plugin whose manifest declares another identity', () => {
    addPlugin('webhooks', { './client': './dist/client.js' }, { pluginId: 'hooks' })
    declare({ plugins: ['webhooks'] })
    expect(() => appPlugins.readAppPlugins(root)).toThrow(/must declare pluginId "webhooks"/)
  })

  it('rejects a plugin already bundled with the starter pack', () => {
    addPlugin('notes', { './client': './dist/client.js' })
    declare({ plugins: ['notes'] })
    expect(() => appPlugins.readAppPlugins(root)).toThrow(/"notes" is already bundled/)
  })
})
