import { test } from '@japa/runner'
import request from 'supertest'
import sinon from 'sinon'
import type { HttpContext } from '@adonisjs/core/http'
import { hookRegistry, pluginRegistry, type PluginAuditService } from '@saas/plugins-core'
import { auditEventEmitter } from '#services/audit_event_emitter'
import { AUDIT_EVENT_TYPES } from '#constants/audit_events'
import { truncateAllTables } from '../bootstrap.js'
import { mountPluginFixture } from './helpers/plugin_fixtures.js'
import {
  BASE_URL,
  createTenant,
  createUser,
  loginAndGetCookie,
} from './helpers/plugin_purchase_fixtures.js'

const PLUGIN_ID = 'admin-demo'
const ITEMS = `/api/v1/apps/${PLUGIN_ID}/admin/items`

function http(ctx: unknown): HttpContext {
  return ctx as HttpContext
}

let audit!: PluginAuditService

await mountPluginFixture(
  {
    pluginId: PLUGIN_ID,
    packageName: `@plugins/${PLUGIN_ID}`,
    version: '1.0.0',
    tier: 'C',
    requestedCapabilities: [
      { capability: 'app:routes', reason: 'Test' },
      // Reading ctx.tenantDb requires a database capability
      { capability: 'app:db:read', reason: 'Test' },
    ],
  },
  async (context) => {
    audit = context.audit
    const { routes } = context
    // What the handler gets: no tenant and no tenant transaction, only the administrator
    await routes.get(
      '/admin/items',
      (ctx) => {
        http(ctx).response.ok({
          tenant: ctx.tenant ?? null,
          tenantDb: ctx.tenantDb !== undefined,
          userId: ctx.auth?.user?.id,
        })
      },
      { admin: true }
    )
    await routes.delete(
      '/admin/items/:id',
      async (ctx) => {
        const id = String(http(ctx).params.id)
        await audit.record(ctx, {
          action: 'item.deleted',
          resourceType: 'item',
          resourceId: id,
          metadata: { reason: 'test' },
        })
        http(ctx).response.noContent()
      },
      { admin: true }
    )
  }
)

test.group('Plugin admin routes', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  group.teardown(() => {
    hookRegistry.removeAllPluginHooks(PLUGIN_ID)
    pluginRegistry.unregister(PLUGIN_ID)
  })

  function spyAudit(cleanup: (handler: () => void) => void) {
    const emit = sinon.spy(auditEventEmitter, 'emit')
    cleanup(() => emit.restore())
    return () =>
      emit.args
        .map(([event]) => event)
        .filter((event) => event.type === AUDIT_EVENT_TYPES.PLUGIN_CUSTOM)
  }

  test('refuses visitors and users who are not administrators', async ({ assert, cleanup }) => {
    const audited = spyAudit(cleanup)
    await request(BASE_URL).get(ITEMS).expect(401)
    await request(BASE_URL).delete(`${ITEMS}/1`).expect(401)

    // The owner of a workspace is not an administrator of the app
    const { tenant, owner } = await createTenant()
    const cookies = await loginAndGetCookie(owner.email)
    for (const call of [request(BASE_URL).get(ITEMS), request(BASE_URL).delete(`${ITEMS}/1`)]) {
      const response = await call.set('Cookie', cookies).set('X-Tenant-ID', String(tenant.id))
      assert.equal(response.status, 403)
    }
    assert.lengthOf(audited(), 0)
  })

  test('an administrator reaches the handler with no tenant, audited as the actor', async ({
    assert,
    cleanup,
  }) => {
    const audited = spyAudit(cleanup)
    const admin = await createUser('admin')
    const cookies = await loginAndGetCookie(admin.email)

    const listed = await request(BASE_URL).get(ITEMS).set('Cookie', cookies).expect(200)
    assert.deepEqual(listed.body, { tenant: null, tenantDb: false, userId: admin.id })

    await request(BASE_URL).delete(`${ITEMS}/42`).set('Cookie', cookies).expect(204)
    const events = audited()
    assert.lengthOf(events, 1)
    assert.containsSubset(events[0], {
      tenantId: null,
      actor: { type: 'user', id: admin.id },
      resource: { type: 'item', id: '42' },
      meta: { action: 'item.deleted', reason: 'test', pluginId: PLUGIN_ID },
    })
  })
})
