import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { SUPPORTED_LOCALES } from '@saas/plugins-core'
import { SKELETON_TRANSLATIONS } from '@/lib/i18n/skeleton-translations'

const REPO_ROOT = path.resolve(__dirname, '../../../../..')
const SCANNED_ROOTS = ['apps', 'packages', 'plugins']
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'build', 'tests', 'e2e', 'coverage'])
// The owner of the app's default locale.
const OWNER = 'packages/plugins-core/src/i18n/locales.ts'
// Not fallbacks: a static English page whose text is English.
const ALLOWED = new Set(['apps/web/proxy.ts'])

// A locale fallback or default written as the literal 'en' / 'en-US'.
const HARD_CODED_FALLBACK = [
  /\bDEFAULT_LOCALE\b/,
  /(?:\?\?|\|\|)\s*['"]en(?:-us)?['"]/i,
  /\b\w*(?:locale|lang)\w*\s*[:=]\s*\{?\s*['"]en(?:-us)?['"]/i,
]

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const fullPath = path.join(dir, name)
    if (name.startsWith('.') || SKIPPED_DIRS.has(name)) {
      return []
    }
    if (statSync(fullPath).isDirectory()) {
      return sourceFiles(fullPath)
    }
    const isSource = /\.(ts|tsx)$/.test(name) && !/\.(test|spec|d)\.tsx?$/.test(name)
    const isCatalog = /translations\.ts$/.test(name)
    return isSource && !isCatalog ? [fullPath] : []
  })
}

it('no module other than the owner hard-codes the default locale', () => {
  const offenders = SCANNED_ROOTS.flatMap((root) => sourceFiles(path.join(REPO_ROOT, root)))
    .map((file) => path.relative(REPO_ROOT, file))
    .filter((file) => file !== OWNER && !ALLOWED.has(file))
    .flatMap((file) =>
      readFileSync(path.join(REPO_ROOT, file), 'utf8')
        .split('\n')
        .flatMap((line, index) =>
          HARD_CODED_FALLBACK.some((pattern) => pattern.test(line)) ? [`${file}:${index + 1}: ${line.trim()}`] : []
        )
    )

  expect(offenders).toEqual([])
})

it('the skeleton ships a catalog for each supported locale', () => {
  expect(Object.keys(SKELETON_TRANSLATIONS).sort()).toEqual([...SUPPORTED_LOCALES].sort())
})
