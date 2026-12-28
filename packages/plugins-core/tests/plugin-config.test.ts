import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, describe, it, expect, vi } from 'vitest'
import { ALL_PLUGINS, MAIN_APP_PLUGIN } from '../../config/plugins.config.js'
import { APP_PLUGINS } from '../../config/plugins.app.js'
import { getMainAppClientDesign } from '../../config/main-app.client.ts'
import {
  assertManifestIdentity,
  isPluginRegistered,
  loadAllPluginManifests,
  loadPluginManifest,
  loadPluginServer,
  serverPluginManifests,
} from '../../config/plugins.server.js'
import {
  reconcilePluginMigrationHistory,
  resolvePluginMigrationDirsSync,
  type MigrationHistoryClient,
} from '../../config/plugins.migrations.js'
import { validatePluginManifest } from '../src/types/manifest.js'

const ROOT = resolve(import.meta.dirname, '../../..')

describe('tracked plugin configuration', () => {
  it('only references plugins that exist in this repository', async () => {
    const { dependencies } = JSON.parse(
      readFileSync(join(ROOT, 'packages/config/package.json'), 'utf-8')
    ) as { dependencies: Record<string, string> }
    // App plugins (app-plugins.json) are added to @saas/config by the pnpm hook, not package.json
    const configured = Object.values(ALL_PLUGINS)
      .filter((plugin) => !(plugin.id in APP_PLUGINS))
      .map((plugin) => plugin.packageName)

    expect(Object.keys(dependencies).filter((name) => name.startsWith('@plugins/')).sort()).toEqual(
      [...configured].sort()
    )
    const manifests = await loadAllPluginManifests()
    expect([...manifests.keys()].sort()).toEqual(Object.keys(ALL_PLUGINS).sort())
    for (const manifest of manifests.values()) {
      expect(validatePluginManifest(manifest)).toEqual({ valid: true, errors: [], warnings: [] })
    }
  })

  it('statically imports the client module of the configured main-app plugin', async () => {
    const configured = (await MAIN_APP_PLUGIN.clientImport()) as { clientDesign?: unknown }

    expect(getMainAppClientDesign()).toBe(configured.clientDesign)
  })
})

describe('server plugin loaders', () => {
  afterEach(() => vi.restoreAllMocks())

  it.each(['constructor', 'toString', '__proto__'])(
    'treats inherited object key "%s" as an unknown plugin',
    async (pluginId) => {
      expect(serverPluginManifests[pluginId]).toBeUndefined()
      expect(isPluginRegistered(pluginId)).toBe(false)
      expect(await loadPluginManifest(pluginId)).toBeNull()
      expect(await loadPluginServer(pluginId)).toBeNull()
    }
  )

  it('rejects a manifest of another plugin or package', () => {
    const manifest = { pluginId: 'notes', packageName: '@plugins/notes' }

    expect(() => assertManifestIdentity(manifest, 'notes', '@plugins/notes')).not.toThrow()
    expect(() => assertManifestIdentity(manifest, 'foo', '@plugins/notes')).toThrow(/identity mismatch/)
    expect(() => assertManifestIdentity(manifest, 'notes', '@plugins/foo')).toThrow(/identity mismatch/)
    expect(() => assertManifestIdentity(null, 'notes', '@plugins/notes')).toThrow(/identity mismatch/)
  })

  it('does not load a plugin whose manifest claims another identity', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const notes = ALL_PLUGINS.notes
    const packageName = notes.packageName
    vi.resetModules()
    const config = await import('../../config/plugins.config.js')
    config.ALL_PLUGINS.notes.packageName = '@plugins/other'
    const server = await import('../../config/plugins.server.js')
    const migrations = await import('../../config/plugins.migrations.js')

    expect((await server.loadAllPluginManifests()).has('notes')).toBe(false)
    expect(migrations.resolvePluginMigrationDirsSync().map((m) => m.pluginId)).not.toContain('notes')
    expect(error).toHaveBeenCalled()
    expect(warn).toHaveBeenCalled()

    config.ALL_PLUGINS.notes.packageName = packageName
  })
})

interface HistoryRow {
  id: number
  name: string
}

function fakeHistory(rows: HistoryRow[] | null): {
  client: MigrationHistoryClient
  updates: number
} {
  const fake = {
    updates: 0,
    client: {
      async rawQuery(sql: string, bindings: unknown[] = []): Promise<{ rows: unknown[] }> {
        if (sql.includes('to_regclass')) return { rows: [{ name: rows ? 'adonis_schema' : null }] }
        if (sql.startsWith('SELECT')) return { rows: (rows ?? []).map((row) => ({ ...row })) }
        const row = rows?.find(({ id }) => id === bindings[1])
        if (!sql.startsWith('UPDATE') || !row) throw new Error(`Unexpected query: ${sql}`)
        row.name = bindings[0] as string
        fake.updates++
        return { rows: [] }
      },
    },
  }
  return fake
}

describe('plugin migration history', () => {
  const FILE = '001_create_notes_table'
  const currentDir = resolvePluginMigrationDirsSync().find((m) => m.pluginId === 'notes')!.migrationDir

  it('keeps the key existing databases already hold for this checkout', async () => {
    expect(currentDir).toBe(join(ROOT, 'plugins/notes/database/migrations'))
    const rows = [{ id: 1, name: `${currentDir}/${FILE}` }]
    const history = fakeHistory(rows)

    expect(await reconcilePluginMigrationHistory(history.client)).toBe(0)
    expect(history.updates).toBe(0)
    expect(rows[0].name).toBe(`${currentDir}/${FILE}`)
  })

  it.each([
    ['another checkout', '/srv/releases/41/plugins/notes/database/migrations'],
    ['a relative path', '../../plugins/notes/database/migrations'],
    ['an installed package', '../../node_modules/@plugins/notes/database/migrations'],
    ['a pnpm store', '/app/node_modules/.pnpm/x/node_modules/@plugins/notes/database/migrations'],
  ])('recognises migrations recorded from %s', async (_name, oldDir) => {
    const rows = [{ id: 7, name: `${oldDir}/${FILE}` }]

    expect(await reconcilePluginMigrationHistory(fakeHistory(rows).client)).toBe(1)
    expect(rows).toEqual([{ id: 7, name: `${currentDir}/${FILE}` }])
  })

  it('leaves core rows, unknown plugins and already recorded migrations alone', async () => {
    const rows = [
      { id: 1, name: 'database/migrations/1_create_users_table' },
      { id: 2, name: '/old/plugins/unknown/database/migrations/001_x' },
      { id: 3, name: `/old/plugins/notes/database/migrations/${FILE}` },
      { id: 4, name: `${currentDir}/${FILE}` },
    ]
    const before = structuredClone(rows)

    expect(await reconcilePluginMigrationHistory(fakeHistory(rows).client)).toBe(0)
    expect(rows).toEqual(before)
  })

  it('does nothing on a database without migration history', async () => {
    expect(await reconcilePluginMigrationHistory(fakeHistory(null).client)).toBe(0)
  })
})
