import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { request as openRequest, type ClientRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from '@japa/runner'
import request from 'supertest'
import type { HttpContext } from '@adonisjs/core/http'
import {
  hookRegistry,
  pluginRegistry,
  type PluginHttpContext,
  type PluginManifest,
} from '@saas/plugins-core'
import type Tenant from '#models/tenant'
import type User from '#models/user'
import { truncateAllTables } from '../bootstrap.js'
import { mountPluginFixture, setPluginEnabled } from './helpers/plugin_fixtures.js'
import { BASE_URL, createTenant, loginAndGetCookie } from './helpers/plugin_purchase_fixtures.js'

const PLUGIN_ID = 'upload-fixture'
const CONTENT = 'content of the upload'
/** A file of somebody else in the temporary folder */
const FOREIGN = 'foreign-file'
const BOUNDARY = 'upload-boundary'

const manifest: PluginManifest = {
  pluginId: PLUGIN_ID,
  packageName: `@plugins/${PLUGIN_ID}`,
  version: '1.0.0',
  tier: 'B',
  requestedCapabilities: [{ capability: 'app:routes', reason: 'Test' }],
}

type Handler = (ctx: HttpContext) => Promise<void>

/** What the routes do. The tests replace it */
let handler: Handler = async () => {}

await mountPluginFixture(manifest, async ({ routes }) => {
  const run = (ctx: PluginHttpContext): Promise<void> => handler(ctx as unknown as HttpContext)
  await routes.post('/upload', run)
  await routes.post('/public/:tenantId/upload', run, { public: true })
})

function part(name: string, content: string): string {
  return (
    `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"; filename="${name}.txt"\r\n` +
    `Content-Type: text/plain\r\n\r\n${content}`
  )
}

async function waitUntil(condition: () => Promise<boolean> | boolean): Promise<void> {
  for (let attempt = 0; attempt < 60 && !(await condition()); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

test.group('Temporary files of uploads', (group) => {
  const originalTmpDir = process.env.TMPDIR
  let folder: string
  let tenant: Tenant
  let owner: User

  group.each.setup(async () => {
    await truncateAllTables()
    ;({ tenant, owner } = await createTenant())
    await setPluginEnabled(tenant, PLUGIN_ID, true)
    handler = async ({ response }) => response.noContent()

    // The API runs in this process, so it uses this folder too
    folder = await mkdtemp(join(tmpdir(), 'upload-spec-'))
    process.env.TMPDIR = folder
    await writeFile(join(folder, FOREIGN), 'foreign')
  })

  group.each.teardown(async () => {
    if (originalTmpDir === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = originalTmpDir
    await rm(folder, { recursive: true })
  })

  group.teardown(() => {
    hookRegistry.removeAllPluginHooks(PLUGIN_ID)
    pluginRegistry.unregister(PLUGIN_ID)
  })

  function publicPath(tenantId: number = tenant.id): string {
    return `/api/v1/apps/${PLUGIN_ID}/public/${tenantId}/upload`
  }

  function upload(path: string = publicPath()): request.Test {
    return request(BASE_URL).post(path).attach('file', Buffer.from(CONTENT), 'file.txt')
  }

  async function uploads(): Promise<string[]> {
    const names = await readdir(folder)
    return names.filter((name) => name !== FOREIGN)
  }

  async function hasUploads(count: number): Promise<boolean> {
    const names = await uploads()
    return names.length === count
  }

  /** The files are removed right after the response, which the client may see first */
  async function remaining(): Promise<string[]> {
    await waitUntil(() => hasUploads(0))
    return readdir(folder)
  }

  /** Start an upload that the test controls byte by byte */
  function openUpload(contentLength: number): ClientRequest {
    const client = openRequest(`${BASE_URL}${publicPath()}`, {
      method: 'POST',
      headers: {
        'content-type': `multipart/form-data; boundary=${BOUNDARY}`,
        'content-length': contentLength,
      },
    })
    client.on('error', () => {})
    return client
  }

  test('a request without a session leaves nothing', async ({ assert }) => {
    let reached = false
    handler = async () => {
      reached = true
    }

    await upload(`/api/v1/apps/${PLUGIN_ID}/upload`)
      .set('X-Tenant-ID', String(tenant.id))
      .expect(401)

    assert.isFalse(reached)
    assert.deepEqual(await remaining(), [FOREIGN])
  })

  test('a request to a disabled plugin leaves nothing', async ({ assert }) => {
    const other = await createTenant()

    await upload(publicPath(other.tenant.id)).expect(403)
    await upload(`/api/v1/apps/${PLUGIN_ID}/upload`)
      .set('Cookie', await loginAndGetCookie(other.owner.email))
      .set('X-Tenant-ID', String(other.tenant.id))
      .expect(403)

    assert.deepEqual(await remaining(), [FOREIGN])
  })

  test('a handler that moves the file keeps it', async ({ assert }) => {
    const kept = await mkdtemp(join(originalTmpDir ?? '/tmp', 'upload-spec-kept-'))
    handler = async (ctx) => {
      await ctx.request.file('file')!.move(kept, { name: 'moved.txt' })
      ctx.response.noContent()
    }

    try {
      await upload(`/api/v1/apps/${PLUGIN_ID}/upload`)
        .set('Cookie', await loginAndGetCookie(owner.email))
        .set('X-Tenant-ID', String(tenant.id))
        .expect(204)

      assert.deepEqual(await remaining(), [FOREIGN])
      assert.equal(await readFile(join(kept, 'moved.txt'), 'utf8'), CONTENT)
    } finally {
      await rm(kept, { recursive: true })
    }
  })

  test('a handler that {$self} leaves nothing')
    .with(['only reads the files', 'removes a file', 'throws'] as const)
    .run(async ({ assert }, behaviour) => {
      let read: string[] = []
      handler = async ({ request: received, response }) => {
        const files = received.files('files')
        read = await Promise.all(files.map(({ tmpPath }) => readFile(tmpPath!, 'utf8')))
        if (behaviour === 'removes a file') await rm(files[0].tmpPath!)
        if (behaviour === 'throws') throw new Error('handler failed')
        response.noContent()
      }

      await request(BASE_URL)
        .post(publicPath())
        .attach('files[]', Buffer.from('one'), 'one.txt')
        .attach('files[]', Buffer.from('two'), 'two.txt')
        .expect(behaviour === 'throws' ? 500 : 204)

      assert.deepEqual(read, ['one', 'two'])
      assert.deepEqual(await remaining(), [FOREIGN])
    })

  test('the response can still read a file after the handler', async ({ assert }) => {
    async function* readLate(path: string): AsyncGenerator<Buffer> {
      await new Promise((resolve) => setTimeout(resolve, 100))
      yield await readFile(path)
    }
    handler = async (ctx) =>
      ctx.response
        .type('text')
        .stream(Readable.from(readLate(ctx.request.file('file')!.tmpPath!), { objectMode: false }))

    const { text } = await upload().expect(200)

    assert.equal(text, CONTENT)
    assert.deepEqual(await remaining(), [FOREIGN])
  })

  test('a body that cannot be parsed leaves nothing', async ({ assert }) => {
    let reached = false
    handler = async () => {
      reached = true
    }
    // The first file is complete, the second one never ends
    const body = `${part('first', CONTENT)}\r\n${part('second', CONTENT)}`

    const response = await request(BASE_URL)
      .post(publicPath())
      .set('Content-Type', `multipart/form-data; boundary=${BOUNDARY}`)
      .send(body)

    assert.isAtLeast(response.status, 400)
    assert.isFalse(reached)
    assert.deepEqual(await remaining(), [FOREIGN])
  })

  test('a client that leaves during the upload leaves nothing', async ({ assert }) => {
    const client = openUpload(1_000_000)
    client.write(`${part('first', CONTENT)}\r\n${part('second', CONTENT)}`)
    await waitUntil(() => hasUploads(2))
    assert.lengthOf(await uploads(), 2)

    client.destroy()

    assert.deepEqual(await remaining(), [FOREIGN])
  })

  test('a client that leaves during the handler does not take its file away', async ({
    assert,
  }) => {
    const started = Promise.withResolvers<void>()
    const clientLeft = Promise.withResolvers<void>()
    const read = Promise.withResolvers<string>()
    handler = async (ctx) => {
      ctx.response.response.once('close', () => clientLeft.resolve())
      started.resolve()
      await clientLeft.promise
      await new Promise((resolve) => setTimeout(resolve, 100))
      read.resolve(await readFile(ctx.request.file('file')!.tmpPath!, 'utf8').catch(String))
    }
    const body = `${part('file', CONTENT)}\r\n--${BOUNDARY}--\r\n`
    const client = openUpload(Buffer.byteLength(body))
    client.end(body)
    await started.promise

    client.destroy()

    assert.equal(await read.promise, CONTENT)
    assert.deepEqual(await remaining(), [FOREIGN])
  })
})
