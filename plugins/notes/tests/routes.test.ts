import { beforeAll, beforeEach, describe, it, expect, vi } from 'vitest'
import type { PluginBillingService } from '@saas/plugins-core'
import { register } from '../src/server.js'

type Handler = (ctx: unknown) => Promise<void> | void
type Role = 'owner' | 'admin' | 'member' | 'viewer'

interface RequestInput {
  id?: string
  body?: Record<string, unknown>
  query?: Record<string, unknown>
  role?: Role | string
}

interface Reply {
  status: number
  body?: {
    data?: unknown
    meta?: unknown
    error?: string
    message?: string
    errors?: Array<{ field: string; rule: string; message: string }>
  }
}

const NOTE = {
  id: 12,
  tenant_id: 9,
  user_id: 3,
  title: 'Old title',
  content: 'Old content',
  created_at: '2026-01-01',
  updated_at: '2026-01-02',
}

const routes = new Map<string, Handler>()
const rawQuery = vi.fn()

beforeAll(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const add =
    (method: string) =>
    async (path: string, handler: Handler): Promise<void> => {
      routes.set(`${method} ${path}`, handler)
    }
  await register({
    routes: {
      get: add('GET'),
      post: add('POST'),
      put: add('PUT'),
      delete: add('DELETE'),
    } as unknown as Parameters<typeof register>[0]['routes'],
    pluginId: 'notes',
    manifest: {},
    billing: {
      onPurchaseCompleted: vi.fn(),
      onPurchaseRefunded: vi.fn(),
    } as unknown as PluginBillingService,
    hooks: { registerAction: vi.fn(), registerFilter: vi.fn() },
  })
})

beforeEach(() => {
  rawQuery.mockReset()
  rawQuery.mockImplementation(async (sql: string) => ({
    rows: sql.includes('COUNT(*)') ? [{ total: '120' }] : [NOTE],
  }))
})

async function call(route: string, input: RequestInput = {}): Promise<Reply> {
  const reply: Reply = { status: 0 }
  const send =
    (status: number) =>
    (body?: unknown): void => {
      reply.status = status
      reply.body = body as Reply['body']
    }
  await routes.get(route)!({
    request: {
      body: () => input.body ?? {},
      param: () => input.id,
      qs: () => input.query ?? {},
    },
    response: {
      json: send(200),
      created: send(201),
      noContent: send(204),
      forbidden: send(403),
      notFound: send(404),
      unprocessableEntity: send(422),
    },
    auth: { user: { id: 3 } },
    tenant: { id: 9, membership: { role: input.role ?? 'owner' } },
    tenantDb: { rawQuery },
  })
  return reply
}

describe('note id', () => {
  it.each(['abc', '12abc', '0', '-1', '1.5', '99999999999', '', undefined])(
    'answers 404 for "%s" without querying',
    async (id) => {
      for (const route of ['GET /notes/:id', 'PUT /notes/:id', 'DELETE /notes/:id']) {
        const reply = await call(route, { id, body: { title: 'x' } })
        expect(reply.status).toBe(404)
        expect(reply.body?.error).toBe('NoteNotFound')
      }
      expect(rawQuery).not.toHaveBeenCalled()
    }
  )

  it('serves a valid id scoped to the tenant', async () => {
    const reply = await call('GET /notes/:id', { id: '12' })

    expect(reply.status).toBe(200)
    expect(reply.body?.data).toMatchObject({ id: 12, content: 'Old content' })
    expect(rawQuery.mock.calls[0][1]).toEqual([9, 12])
  })

  it('answers 404 when the note does not exist', async () => {
    rawQuery.mockResolvedValue({ rows: [] })

    for (const route of ['GET /notes/:id', 'PUT /notes/:id', 'DELETE /notes/:id']) {
      expect((await call(route, { id: '12' })).status).toBe(404)
    }
  })
})

describe('note body', () => {
  it.each([
    ['null title', { title: null }, 'title', 'required'],
    ['empty title', { title: '' }, 'title', 'required'],
    ['blank title', { title: '   ' }, 'title', 'required'],
    ['numeric title', { title: 123 }, 'title', 'string'],
    ['title with a NUL character', { title: 'a\0b' }, 'title', 'string'],
    ['long title', { title: 'a'.repeat(256) }, 'title', 'maxLength'],
    ['object content', { title: 'ok', content: {} }, 'content', 'string'],
    ['long content', { title: 'ok', content: 'a'.repeat(50_001) }, 'content', 'maxLength'],
  ])('answers 422 for %s on create and update', async (_name, body, field, rule) => {
    for (const route of ['POST /notes', 'PUT /notes/:id']) {
      const reply = await call(route, { id: '12', body })
      expect(reply.status).toBe(422)
      expect(reply.body?.error).toBe('ValidationError')
      expect(reply.body?.message).toBeTruthy()
      expect(reply.body?.errors).toEqual([{ field, rule, message: expect.any(String) }])
    }
    expect(rawQuery).not.toHaveBeenCalled()
  })

  it('requires a title on create and reports every invalid field', async () => {
    const reply = await call('POST /notes', { body: { content: 5 } })

    expect(reply.status).toBe(422)
    expect(reply.body?.errors?.map((e) => e.field)).toEqual(['title', 'content'])
  })

  it('creates a note with a trimmed title at the length limits', async () => {
    const title = 'a'.repeat(255)
    const content = 'b'.repeat(50_000)

    expect((await call('POST /notes', { body: { title: ` ${title} `, content } })).status).toBe(201)
    expect(rawQuery.mock.calls[0][1]).toEqual([9, 3, title, content])
  })

  it('keeps fields absent from an update and clears null content', async () => {
    await call('PUT /notes/:id', { id: '12', body: { title: ' New ' } })
    expect(rawQuery.mock.calls[1][1]).toEqual(['New', 'Old content', 9, 12])

    rawQuery.mockClear()
    await call('PUT /notes/:id', { id: '12', body: { content: null } })
    expect(rawQuery.mock.calls[1][1]).toEqual(['Old title', '', 9, 12])
  })
})

describe('note list', () => {
  it('returns the first page of excerpts with pagination metadata', async () => {
    const reply = await call('GET /notes')

    expect(reply.status).toBe(200)
    expect(reply.body?.data).toHaveLength(1)
    expect(reply.body?.meta).toEqual({ total: 120, perPage: 50, currentPage: 1, lastPage: 3 })
    const [sql, bindings] = rawQuery.mock.calls[1]
    expect(sql).toContain('LEFT(content, ?::int)')
    expect(bindings).toEqual([300, 9, 50, 0])
  })

  it('clamps the limit to 100 and offsets by page', async () => {
    const reply = await call('GET /notes', { query: { page: '2', limit: '5000' } })

    expect(reply.body?.meta).toMatchObject({ perPage: 100, currentPage: 2, lastPage: 2 })
    expect(rawQuery.mock.calls[1][1]).toEqual([300, 9, 100, 100])
  })

  it('reports one page when there are no notes', async () => {
    rawQuery.mockImplementation(async (sql: string) => ({
      rows: sql.includes('COUNT(*)') ? [{ total: '0' }] : [],
    }))

    expect((await call('GET /notes')).body).toEqual({
      data: [],
      meta: { total: 0, perPage: 50, currentPage: 1, lastPage: 1 },
    })
  })

  it.each([
    [{ page: '0' }, ['page']],
    [{ page: 'x', limit: '-1' }, ['page', 'limit']],
    [{ limit: ['1', '2'] }, ['limit']],
  ])('answers 422 for %j', async (query, fields) => {
    const reply = await call('GET /notes', { query })

    expect(reply.status).toBe(422)
    expect(reply.body?.errors?.map((e) => e.field)).toEqual(fields)
    expect(rawQuery).not.toHaveBeenCalled()
  })
})

describe('role matrix', () => {
  it.each([
    ['owner', 200, 201, 204],
    ['admin', 200, 201, 204],
    ['member', 200, 201, 403],
    ['viewer', 200, 403, 403],
    ['unknown', 403, 403, 403],
  ])('%s: read %i, write %i, delete %i', async (role, read, write, remove) => {
    expect((await call('GET /notes', { role })).status).toBe(read)
    expect((await call('GET /notes/:id', { role, id: '12' })).status).toBe(read)
    expect((await call('POST /notes', { role, body: { title: 'x' } })).status).toBe(write)
    expect((await call('PUT /notes/:id', { role, id: '12', body: { title: 'x' } })).status).toBe(
      write === 201 ? 200 : 403
    )
    expect((await call('DELETE /notes/:id', { role, id: '12' })).status).toBe(remove)
  })
})
