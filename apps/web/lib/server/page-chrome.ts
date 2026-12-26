import { loadMainAppDesign } from '@saas/config/main-app'
import { isValidPathPattern } from '@/lib/routing/path-pattern'
import { isSafeMode } from '@/lib/server/safe-mode'

export interface PageChromePaths {
  fullPagePaths: string[]
  headerlessPaths: string[]
}

const NO_PATHS: PageChromePaths = { fullPagePaths: [], headerlessPaths: [] }

function readPatterns(value: unknown, field: keyof PageChromePaths): string[] {
  if (value === undefined) {
    return []
  }
  if (!Array.isArray(value)) {
    console.error(`[design] ${field} must be an array of path patterns; ignored`)
    return []
  }
  return value.filter((pattern): pattern is string => {
    if (isValidPathPattern(pattern)) {
      return true
    }
    console.error(`[design] Ignoring invalid ${field} pattern:`, pattern)
    return false
  })
}

/**
 * Read the main-app design's page chrome paths on the server, so the first render
 * already knows which pages draw their own header or whole screen.
 * Design overrides are off in safe mode, so both lists are empty there.
 */
export async function loadPageChromePaths(): Promise<PageChromePaths> {
  if (isSafeMode()) {
    return NO_PATHS
  }
  try {
    const design = await loadMainAppDesign()
    return {
      fullPagePaths: readPatterns(design.fullPagePaths, 'fullPagePaths'),
      headerlessPaths: readPatterns(design.headerlessPaths, 'headerlessPaths'),
    }
  } catch {
    return NO_PATHS
  }
}
