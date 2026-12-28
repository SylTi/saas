/**
 * Notes Plugin - Server Entrypoint
 *
 * A Tier B plugin demonstrating:
 * - CRUD routes under /api/v1/apps/notes
 * - Tenant-scoped database tables with RLS
 * - Plugin-specific authorization
 * - A one-off purchase (demo credit pack) sold and refunded via host billing
 *
 * ⚠️ ═══════════════════════════════════════════════════════════════════════ ⚠️
 * ⚠️  DEMO ONLY - NOT FOR PRODUCTION USE                                     ⚠️
 * ⚠️                                                                          ⚠️
 * ⚠️  The authz resolver only looks at the tenant role of the user:           ⚠️
 * ⚠️  the plugin_notes_roles tables are not consulted.                        ⚠️
 * ⚠️                                                                          ⚠️
 * ⚠️  For production: implement RBAC checks against plugin_notes_roles tables ⚠️
 * ⚠️ ═══════════════════════════════════════════════════════════════════════ ⚠️
 */

import type { AuthzContext, AuthzCheck, AuthzDecision, PaginatedResponse } from '@saas/shared'
import {
  MCP_TOOLS_HOOK,
  type HookListenerRegistry,
  type McpToolsFilterValue,
  type PluginBillingService,
} from '@saas/plugins-core'

/**
 * Routes registrar interface.
 * Provided by the plugin system at registration time.
 *
 * NOTE: Methods return Promise<void> because route registration is async
 * (middleware collection is lazily loaded). Always await route registrations.
 */
interface RoutesRegistrar {
  get(path: string, handler: (ctx: HttpContext) => Promise<void> | void): Promise<void>
  post(path: string, handler: (ctx: HttpContext) => Promise<void> | void): Promise<void>
  put(path: string, handler: (ctx: HttpContext) => Promise<void> | void): Promise<void>
  delete(path: string, handler: (ctx: HttpContext) => Promise<void> | void): Promise<void>
}
import type { CreateNoteDTO, UpdateNoteDTO, NoteDTO, NoteListItemDTO } from './types.js'
import { NOTE_EXCERPT_LENGTH, NOTES_ABILITIES } from './types.js'
import { notesText } from './translations.js'
import { getCreditBalance, grantPurchasedCredits, revokeRefundedCredits } from './credits.js'
import { addNotesMcpTools } from './mcp_tools.js'
import {
  parsePositiveInteger,
  validateNoteBody,
  validatePagination,
  type ValidationIssue,
} from './validation.js'

/**
 * Plugin context passed during registration.
 */
interface PluginContext {
  routes: RoutesRegistrar
  pluginId: string
  manifest: unknown
  billing: PluginBillingService
  hooks: HookListenerRegistry
}

/**
 * HTTP Context type (simplified for plugin use).
 */
interface HttpContext {
  request: {
    body: () => Record<string, unknown>
    param: (key: string) => string | undefined
    qs: () => Record<string, unknown>
  }
  response: {
    json: (data: unknown) => void
    created: (data: unknown) => void
    noContent: () => void
    notFound: (data: unknown) => void
    forbidden: (data: unknown) => void
    unprocessableEntity: (data: unknown) => void
  }
  auth: {
    user?: { id: number }
  }
  tenant?: {
    id: number
    membership: { role: string }
  }
  tenantDb?: TenantDbClient
  plugin?: {
    id: string
    grantedCapabilities: string[]
  }
}

type DbQueryResult<T> = { rows: T[] }

interface TenantDbClient {
  rawQuery<T = unknown>(sql: string, bindings?: unknown[]): Promise<DbQueryResult<T>>
}

type NotesTenantRole = 'owner' | 'admin' | 'member' | 'viewer'

function normalizeTenantRole(role: unknown): NotesTenantRole | null {
  if (role === 'owner' || role === 'admin' || role === 'member' || role === 'viewer') {
    return role
  }
  return null
}

type NoteRow = {
  id: number
  tenant_id: number
  user_id: number
  title: string
  content: string | null
  created_at: string
  updated_at: string
}

function serializeNote(row: NoteRow): NoteDTO {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function respondNoteNotFound(ctx: HttpContext): void {
  ctx.response.notFound({
    error: 'NoteNotFound',
    message: notesText('api.note.notFound'),
  })
}

function respondInvalid(ctx: HttpContext, errors: ValidationIssue[]): void {
  ctx.response.unprocessableEntity({
    error: 'ValidationError',
    message: errors.length === 1 ? errors[0].message : notesText('api.validation.failed'),
    errors,
  })
}

/**
 * Check authorization for a notes ability.
 *
 * ⚠️ DEMO: This is a simplified check that uses the authzResolver directly.
 * In production, this would call the actual AuthzService via dependency injection.
 */
async function checkAuthz(
  ctx: HttpContext,
  ability: string
): Promise<{ allowed: boolean; reason?: string }> {
  const tenantRole = normalizeTenantRole(ctx.tenant?.membership?.role)
  const authzCtx: AuthzContext = {
    tenantId: ctx.tenant!.id,
    userId: ctx.auth.user!.id,
    tenantRole: tenantRole ?? undefined,
  }

  const decision = await authzResolver(authzCtx, { ability })
  return { allowed: decision.allow, reason: decision.reason }
}

/**
 * Run a handler only for users who have the ability. Others get a 403.
 */
function withAbility(
  ability: string,
  deniedKey: Parameters<typeof notesText>[0],
  handler: (ctx: HttpContext) => Promise<void>
): (ctx: HttpContext) => Promise<void> {
  return async (ctx) => {
    const authz = await checkAuthz(ctx, ability)
    if (!authz.allowed) {
      return ctx.response.forbidden({
        error: 'AuthzDenied',
        message: authz.reason || notesText(deniedKey),
      })
    }

    return handler(ctx)
  }
}

/**
 * Register plugin routes.
 */
export async function register(context: PluginContext): Promise<void> {
  const { routes, billing, hooks } = context

  // Credit pack fulfilment and refund clawback (run in the payment webhook transaction)
  billing.onPurchaseCompleted(grantPurchasedCredits)
  billing.onPurchaseRefunded(revokeRefundedCredits)

  // Tools for AI assistants, served by the MCP plugin when it is installed (SaasBackbone/plugin-mcp)
  hooks.registerFilter(MCP_TOOLS_HOOK, (value) => addNotesMcpTools(value as McpToolsFilterValue))

  // GET /api/v1/apps/notes/notes - List notes
  await routes.get('/notes', withAbility(NOTES_ABILITIES.NOTE_READ, 'api.authz.readDenied', async (ctx) => {
    const pagination = validatePagination(ctx.request.qs())
    if (pagination.errors) {
      return respondInvalid(ctx, pagination.errors)
    }
    const { page, limit } = pagination.data

    const countResult = await ctx.tenantDb!.rawQuery<{ total: string }>(
      `SELECT COUNT(*) AS total FROM plugin_notes_notes WHERE tenant_id = ?`,
      [ctx.tenant!.id]
    )
    const total = Number(countResult.rows[0]?.total ?? 0)

    const result = await ctx.tenantDb!.rawQuery<NoteRow>(
      `SELECT id, tenant_id, user_id, title, LEFT(content, ?::int) AS content,
              created_at, updated_at
       FROM plugin_notes_notes
       WHERE tenant_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT ? OFFSET ?`,
      [NOTE_EXCERPT_LENGTH, ctx.tenant!.id, limit, (page - 1) * limit]
    )

    const body: PaginatedResponse<NoteListItemDTO> = {
      data: result.rows.map(serializeNote),
      meta: {
        total,
        perPage: limit,
        currentPage: page,
        lastPage: Math.max(1, Math.ceil(total / limit)),
      },
    }
    ctx.response.json(body)
  }))

  // GET /api/v1/apps/notes/notes/:id - Get note
  await routes.get('/notes/:id', withAbility(NOTES_ABILITIES.NOTE_READ, 'api.authz.readDenied', async (ctx) => {
    const noteId = parsePositiveInteger(ctx.request.param('id'))
    if (noteId === null) {
      return respondNoteNotFound(ctx)
    }

    const result = await ctx.tenantDb!.rawQuery<NoteRow>(
      `SELECT id, tenant_id, user_id, title, content, created_at, updated_at
       FROM plugin_notes_notes
       WHERE tenant_id = ? AND id = ?
       LIMIT 1`,
      [ctx.tenant!.id, noteId]
    )
    const note = result.rows[0]

    if (!note) {
      return respondNoteNotFound(ctx)
    }

    ctx.response.json({ data: serializeNote(note) })
  }))

  // POST /api/v1/apps/notes/notes - Create note
  await routes.post('/notes', withAbility(NOTES_ABILITIES.NOTE_WRITE, 'api.authz.createDenied', async (ctx) => {
    const input = validateNoteBody(ctx.request.body(), { titleRequired: true })
    if (input.errors) {
      return respondInvalid(ctx, input.errors)
    }

    const insertResult = await ctx.tenantDb!.rawQuery<NoteRow>(
      `INSERT INTO plugin_notes_notes (
         tenant_id, user_id, title, content, created_at, updated_at
       )
       VALUES (?, ?, ?, NULLIF(?, ''), NOW(), NOW())
       RETURNING id, tenant_id, user_id, title, content, created_at, updated_at`,
      [ctx.tenant!.id, ctx.auth.user!.id, input.data.title, input.data.content ?? '']
    )

    ctx.response.created({ data: serializeNote(insertResult.rows[0]) })
  }))

  // PUT /api/v1/apps/notes/notes/:id - Update note
  await routes.put('/notes/:id', withAbility(NOTES_ABILITIES.NOTE_WRITE, 'api.authz.updateDenied', async (ctx) => {
    const noteId = parsePositiveInteger(ctx.request.param('id'))
    if (noteId === null) {
      return respondNoteNotFound(ctx)
    }

    const input = validateNoteBody(ctx.request.body(), { titleRequired: false })
    if (input.errors) {
      return respondInvalid(ctx, input.errors)
    }

    const existingResult = await ctx.tenantDb!.rawQuery<NoteRow>(
      `SELECT id, tenant_id, user_id, title, content, created_at, updated_at
       FROM plugin_notes_notes
       WHERE tenant_id = ? AND id = ?
       LIMIT 1`,
      [ctx.tenant!.id, noteId]
    )
    const existing = existingResult.rows[0]
    if (!existing) {
      return respondNoteNotFound(ctx)
    }

    const nextTitle = input.data.title ?? existing.title
    const nextContent = input.data.content !== undefined ? input.data.content : existing.content

    const updateResult = await ctx.tenantDb!.rawQuery<NoteRow>(
      `UPDATE plugin_notes_notes
       SET title = ?, content = NULLIF(?, ''), updated_at = NOW()
       WHERE tenant_id = ? AND id = ?
       RETURNING id, tenant_id, user_id, title, content, created_at, updated_at`,
      [nextTitle, nextContent ?? '', ctx.tenant!.id, noteId]
    )

    ctx.response.json({ data: serializeNote(updateResult.rows[0]) })
  }))

  // DELETE /api/v1/apps/notes/notes/:id - Delete note (more restrictive than write)
  await routes.delete('/notes/:id', withAbility(NOTES_ABILITIES.NOTE_DELETE, 'api.authz.deleteDenied', async (ctx) => {
    const noteId = parsePositiveInteger(ctx.request.param('id'))
    if (noteId === null) {
      return respondNoteNotFound(ctx)
    }

    const deleteResult = await ctx.tenantDb!.rawQuery<{ id: number }>(
      `DELETE FROM plugin_notes_notes
       WHERE tenant_id = ? AND id = ?
       RETURNING id`,
      [ctx.tenant!.id, noteId]
    )

    if (deleteResult.rows.length === 0) {
      return respondNoteNotFound(ctx)
    }
    ctx.response.noContent()
  }))

  // GET /api/v1/apps/notes/credits - Credit balance and purchasable packs
  await routes.get('/credits', withAbility(NOTES_ABILITIES.NOTE_READ, 'api.authz.readDenied', async (ctx) => {
    const balance = await getCreditBalance(ctx.tenantDb!, ctx.tenant!.id)
    const packs = await billing.listPurchasables(ctx)
    ctx.response.json({ data: { balance, packs } })
  }))

  // POST /api/v1/apps/notes/credits/checkout - Start a credit pack checkout
  // (the host requires the caller's billing-manage permission)
  await routes.post('/credits/checkout', async (ctx: HttpContext) => {
    const body = ctx.request.body()
    const fields = ['sku', 'successUrl', 'cancelUrl'] as const
    const missing = fields.filter((field) => typeof body[field] !== 'string' || body[field] === '')
    if (missing.length > 0) {
      return ctx.response.unprocessableEntity({
        error: 'ValidationError',
        message: notesText('api.validation.checkoutFieldsRequired'),
        errors: missing.map((field) => ({
          field,
          message: notesText('api.validation.checkoutFieldsRequired'),
          rule: 'required',
        })),
      })
    }

    const checkout = await billing.createPurchaseCheckout(ctx, {
      sku: body.sku as string,
      successUrl: body.successUrl as string,
      cancelUrl: body.cancelUrl as string,
    })
    ctx.response.created({ data: checkout })
  })

  console.log('[notes] Plugin routes registered')
}

/**
 * Authorization resolver for the notes namespace.
 *
 * Handles abilities like:
 * - notes.note.read
 * - notes.note.write
 * - notes.note.delete
 *
 * ⚠️ DEMO IMPLEMENTATION ⚠️
 * This resolver uses simplified logic for demonstration.
 * In production, implement proper RBAC checks against plugin_notes_roles tables.
 */
export async function authzResolver(
  ctx: AuthzContext,
  check: AuthzCheck
): Promise<AuthzDecision> {
  const { ability } = check
  const role = normalizeTenantRole(ctx.tenantRole)

  if (!role) {
    return {
      allow: false,
      reason: notesText('api.authz.tenantRoleRequired'),
    }
  }

  switch (ability) {
    case NOTES_ABILITIES.NOTE_READ:
      return { allow: true }

    case NOTES_ABILITIES.NOTE_WRITE:
      return {
        allow: role === 'owner' || role === 'admin' || role === 'member',
        reason: role === 'viewer' ? notesText('api.authz.viewerReadOnly') : undefined,
      }

    case NOTES_ABILITIES.NOTE_DELETE:
      return {
        allow: role === 'owner' || role === 'admin',
        reason:
          role === 'member' || role === 'viewer'
            ? notesText('api.authz.adminOwnerDeleteOnly')
            : undefined,
      }

    default:
      // Unknown ability - deny (fail-closed)
      return {
        allow: false,
        reason: notesText('api.authz.unknownAbility', { ability }),
      }
  }
}

// Export types
export type { NoteDTO, NoteListItemDTO, CreateNoteDTO, UpdateNoteDTO }
export { NOTES_ABILITIES }
