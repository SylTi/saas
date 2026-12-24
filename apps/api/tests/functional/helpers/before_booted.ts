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
  const { stdout, stderr } = await promisify(execFile)(
    process.execPath,
    ['--import', '@poppinss/ts-exec', '--input-type=module', '--eval', source],
    { cwd: app.makePath(), timeout: 25_000 }
  )
  return stdout + stderr
}
