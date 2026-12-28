import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { translations } from '../src/translations.js'

const ROOT = join(import.meta.dirname, '..')

describe('notes manifest', () => {
  it('declares every table its migrations create, so their RLS is verified', () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, 'plugin.meta.json'), 'utf-8')) as {
      tables: Array<{ name: string; hasTenantId: boolean }>
    }
    const migrationsDir = join(ROOT, 'database/migrations')
    const created = new Set(
      readdirSync(migrationsDir).flatMap((file) =>
        [...readFileSync(join(migrationsDir, file), 'utf-8').matchAll(/'(plugin_notes_\w+)'/g)].map(
          (match) => match[1]
        )
      )
    )

    expect(created).toContain('plugin_notes_role_resource_grants')
    expect(manifest.tables.map((table) => table.name).sort()).toEqual([...created].sort())
    expect(manifest.tables.every((table) => table.hasTenantId)).toBe(true)
  })

  it('translates the label of every scope of its auth token kinds, in English as declared', () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, 'plugin.meta.json'), 'utf-8')) as {
      authTokens: {
        kinds: Array<{
          scopes: Array<{ label: string; labelKey?: { namespace: string; key: string } }>
        }>
      }
    }
    const scopes = manifest.authTokens.kinds.flatMap((kind) => kind.scopes)

    expect(scopes.length).toBeGreaterThan(0)
    for (const { label, labelKey } of scopes) {
      expect(labelKey?.namespace).toBe('notes')
      expect(translations.en[labelKey!.key]).toBe(label)
      expect(translations.fr[labelKey!.key]).toBeTruthy()
    }
  })
})
