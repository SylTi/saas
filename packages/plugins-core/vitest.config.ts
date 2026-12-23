import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    // Bundled plugins under test must use these sources, not a stale build in dist/
    alias: [
      {
        find: /^@saas\/plugins-core$/,
        replacement: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
      },
    ],
  },
  plugins: [
    {
      name: 'resolve-ts-over-js',
      enforce: 'pre',
      async resolveId(source, importer) {
        // Rewrite .js imports from src/ to .ts so vitest picks up source files
        // instead of stale compiled .js artifacts in src/
        // Relative imports between src/ files carry no '/src/' segment, so match on the importer too
        // packages/config compiles next to its sources, so it needs the same treatment
        if (
          importer &&
          source.endsWith('.js') &&
          (source.includes('/src/') ||
            source.includes('/config/plugins.') ||
            (source.startsWith('.') && /\/(?:plugins-core\/src|packages\/config)\//.test(importer)))
        ) {
          const tsPath = source.replace(/\.js$/, '.ts')
          const resolved = await this.resolve(tsPath, importer, { skipSelf: true })
          if (resolved) return resolved
        }
        return null
      },
    },
  ],
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
})
