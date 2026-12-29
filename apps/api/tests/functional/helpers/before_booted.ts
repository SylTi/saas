import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import app from '@adonisjs/core/services/app'

/**
 * Run a script in a separate process, in the state the providers meet while they boot:
 * the container is ready, but `@adonisjs/lucid/services/db` and the other service modules
 * are still undefined. The test runner has already booted, so it cannot reproduce it.
 *
 * @param script - Body of an async function. It can use `await import('#services/...')`
 * @returns what the process printed
 */
export async function runBeforeBooted(script: string): Promise<string> {
  // Hooks run in the order they were added: this one is added before any service module is loaded
  const source = `
    import 'reflect-metadata'
    import { Ignitor } from '@adonisjs/core'
    const root = new URL('./', ${JSON.stringify(app.appRoot.href)})
    const ignitor = new Ignitor(root, { importer: (path) => import(path.startsWith('.') ? new URL(path, root).href : path) })
    const child = ignitor
      .tap((app) => {
        app.booting(async () => { await import('#start/env') })
        app.booted(async () => { ${script} })
      })
      .createApp('web')
    await child.init()
    await child.boot()
    await child.terminate()
  `
  return runScript(source)
}

/**
 * Start the application in a separate process, as the HTTP server does, without listening:
 * providers boot, preloads run, then the providers are ready.
 *
 * @param setup - Body of an async function that runs before the providers boot
 * @returns what the process printed
 */
export async function runStartup(setup: string): Promise<string> {
  return runScript(`
    import 'reflect-metadata'
    import { Ignitor } from '@adonisjs/core'
    const root = new URL('./', ${JSON.stringify(app.appRoot.href)})
    const child = new Ignitor(root, { importer: (path) => import(path.startsWith('.') ? new URL(path, root).href : path) })
      .tap((app) => {
        app.booting(async () => { await import('#start/env'); ${setup} })
      })
      .createApp('web')
    await child.init()
    await child.boot()
    await child.start(() => {})
    await child.terminate()
  `)
}

/**
 * Run an ace command in a separate process, as `node ace` does.
 *
 * @param setup - Body of an async function that runs once the application has booted
 * @returns what the process printed. Rejects when it exits with an error or does not exit
 */
export async function runAce(argv: string[], setup: string): Promise<string> {
  return runScript(`
    import 'reflect-metadata'
    import { Ignitor } from '@adonisjs/core'
    const root = new URL('./', ${JSON.stringify(app.appRoot.href)})
    await new Ignitor(root, { importer: (path) => import(path.startsWith('.') ? new URL(path, root).href : path) })
      .tap((app) => {
        app.booting(async () => { await import('#start/env') })
        app.booted(async () => { ${setup} })
      })
      .ace()
      .handle(${JSON.stringify(argv)})
  `)
}

async function runScript(source: string): Promise<string> {
  const { stdout, stderr } = await promisify(execFile)(
    process.execPath,
    ['--import', '@poppinss/ts-exec', '--input-type=module', '--eval', source],
    { cwd: app.makePath(), timeout: 25_000, killSignal: 'SIGKILL' }
  )
  return stdout + stderr
}
