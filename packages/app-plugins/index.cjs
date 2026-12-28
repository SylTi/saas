'use strict'

/**
 * App plugins: plugins an app installs on top of the bundled ones without editing
 * a file the starter pack tracks.
 *
 * The app lists plugin IDs in app-plugins.json at the monorepo root, and each plugin
 * is a workspace package in plugins/<id>/ (a git submodule or a clone of its repo):
 *
 *   { "plugins": ["webhooks"] }
 *
 * The app's .pnpmfile.cjs re-exports this module. Its readPackage hook makes
 * @saas/config depend on every listed plugin, so pnpm links them where the loader
 * maps import them. The root postinstall and the build and dev scripts of @saas/config
 * run this file, which writes:
 * - packages/config/plugins.app.ts: the static loader map of the listed plugins
 * - packages/app-plugins/turbo.json: builds the listed plugins before @saas/config
 *
 * Both files are gitignored. Without app-plugins.json they declare no plugin.
 */

const { existsSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const ROOT = resolve(__dirname, '../..')
const DECLARATION = 'app-plugins.json'
const PLUGIN_ID = /^[a-z0-9][a-z0-9_-]*$/

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf-8'))
}

/**
 * Read the plugins listed in app-plugins.json, with the entrypoints of each package.
 * @returns {{ id: string, packageName: string, clientEntrypoint: string, serverEntrypoint?: string }[]}
 */
function readAppPlugins(root = ROOT) {
  const declarationPath = join(root, DECLARATION)
  if (!existsSync(declarationPath)) return []

  let declaration
  try {
    declaration = readJson(declarationPath)
  } catch (error) {
    throw new Error(`${DECLARATION} is not valid JSON: ${error.message}`)
  }

  const { plugins } = declaration ?? {}
  if (!Array.isArray(plugins) || !plugins.every((id) => typeof id === 'string' && PLUGIN_ID.test(id))) {
    throw new Error(`${DECLARATION}: "plugins" must be an array of plugin IDs, e.g. ["webhooks"]`)
  }
  const duplicate = plugins.find((id, index) => plugins.indexOf(id) !== index)
  if (duplicate) {
    throw new Error(`${DECLARATION}: "${duplicate}" is listed more than once`)
  }

  const bundled = readJson(join(root, 'packages/config/package.json')).dependencies ?? {}

  return plugins.map((id) => {
    const pluginDir = join(root, 'plugins', id)
    if (!existsSync(join(pluginDir, 'package.json'))) {
      throw new Error(
        `${DECLARATION}: plugins/${id}/package.json not found. Clone the plugin there, ` +
          'or run "git submodule update --init" if it is a submodule.'
      )
    }

    const pkg = readJson(join(pluginDir, 'package.json'))
    const manifest = readJson(join(pluginDir, 'plugin.meta.json'))
    if (manifest.pluginId !== id || manifest.packageName !== pkg.name) {
      throw new Error(
        `${DECLARATION}: plugins/${id}/plugin.meta.json must declare pluginId "${id}" ` +
          `and packageName "${pkg.name}"`
      )
    }
    if (pkg.name in bundled) {
      throw new Error(`${DECLARATION}: "${id}" is already bundled with the starter pack`)
    }

    const exported = pkg.exports ?? {}
    return {
      id,
      packageName: pkg.name,
      clientEntrypoint: './client' in exported ? `${pkg.name}/client` : pkg.name,
      ...('./server' in exported ? { serverEntrypoint: `${pkg.name}/server` } : {}),
    }
  })
}

/**
 * pnpm hook: @saas/config depends on every app plugin (mandatory rule 2.1).
 */
function readPackage(pkg, _context, root = ROOT) {
  if (pkg.name === '@saas/config') {
    for (const { packageName } of readAppPlugins(root)) {
      pkg.dependencies = { ...pkg.dependencies, [packageName]: 'workspace:*' }
    }
  }
  return pkg
}

function renderLoaderMap(plugins) {
  const entries = plugins.flatMap((plugin) => [
    `  ${JSON.stringify(plugin.id)}: {`,
    `    id: ${JSON.stringify(plugin.id)},`,
    `    packageName: ${JSON.stringify(plugin.packageName)},`,
    ...(plugin.serverEntrypoint
      ? [`    serverEntrypoint: ${JSON.stringify(plugin.serverEntrypoint)},`]
      : []),
    `    clientImport: () => import(${JSON.stringify(plugin.clientEntrypoint)}),`,
    `    manifestImport: () => import(${JSON.stringify(`${plugin.packageName}/plugin.meta.json`)}),`,
    '  },',
  ])

  return [
    `// Generated from ${DECLARATION} by packages/app-plugins/index.cjs. Do not edit.`,
    "import type { PluginConfig } from './plugins.config.js'",
    '',
    'export const APP_PLUGINS: Record<string, PluginConfig> = {',
    ...entries,
    '}',
    '',
  ].join('\n')
}

function renderTurboConfig(plugins) {
  const config = {
    $schema: 'https://turbo.build/schema.json',
    extends: ['//'],
    tasks: {
      build: { dependsOn: plugins.map((plugin) => `${plugin.packageName}#build`) },
    },
  }
  return `${JSON.stringify(config, null, 2)}\n`
}

/**
 * Write the loader map and the turbo config of the app plugins.
 */
function generate(root = ROOT) {
  const plugins = readAppPlugins(root)
  for (const { packageName } of plugins) {
    if (!existsSync(join(root, 'packages/config/node_modules', packageName, 'package.json'))) {
      throw new Error(
        `${DECLARATION}: @saas/config cannot resolve ${packageName}. Create .pnpmfile.cjs at the ` +
          "monorepo root with: module.exports = require('./packages/app-plugins/index.cjs'), " +
          'then run pnpm install.'
      )
    }
  }

  writeIfChanged(join(root, 'packages/config/plugins.app.ts'), renderLoaderMap(plugins))
  writeIfChanged(join(root, 'packages/app-plugins/turbo.json'), renderTurboConfig(plugins))
}

// @saas/config's build runs the generator inside turbo: leave unchanged files alone.
function writeIfChanged(path, content) {
  if (!existsSync(path) || readFileSync(path, 'utf-8') !== content) {
    writeFileSync(path, content)
  }
}

module.exports = { hooks: { readPackage }, readAppPlugins, generate }

if (require.main === module) {
  generate()
}
