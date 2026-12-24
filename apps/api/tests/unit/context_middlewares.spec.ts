import { test } from '@japa/runner'
import sinon from 'sinon'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import AdminContextMiddleware from '#middleware/admin_context_middleware'
import AuthContextMiddleware from '#middleware/auth_context_middleware'
import TenantContextMiddleware from '#middleware/tenant_context_middleware'

const MEMBERSHIP = { id: 3, tenant_id: 42, user_id: 7, role: 'member' }

interface FakeTransaction {
  rawQuery: sinon.SinonStub
  rollback: sinon.SinonStub
}

function createTransaction(membership: typeof MEMBERSHIP | null = MEMBERSHIP): FakeTransaction {
  return {
    rawQuery: sinon.stub().callsFake(async (sql: string) => ({
      rows: sql.includes('app_check_user_membership') && membership ? [membership] : [],
    })),
    rollback: sinon.stub().resolves(),
  }
}

function createCtx(
  overrides: Partial<Record<'authDb' | 'tenantDb', FakeTransaction>> = {}
): HttpContext & { response: { forbidden: sinon.SinonStub } } {
  return {
    auth: { user: { id: 7 } },
    request: { header: () => '42', cookie: () => undefined },
    response: { forbidden: sinon.stub() },
    ...overrides,
  } as unknown as HttpContext & { response: { forbidden: sinon.SinonStub } }
}

const MIDDLEWARES = [
  { name: 'auth', create: () => new AuthContextMiddleware() },
  { name: 'tenant', create: () => new TenantContextMiddleware() },
  { name: 'admin', create: () => new AdminContextMiddleware() },
]

test.group('Context middlewares', (group) => {
  const sandbox = sinon.createSandbox()
  group.each.teardown(() => sandbox.restore())

  function stubPool(trx: FakeTransaction): sinon.SinonStub {
    return sandbox
      .stub(db, 'transaction')
      .callsFake(((callback: (client: unknown) => unknown) => callback(trx)) as never)
  }

  test('{name} context leaves the commit to the transaction when the request succeeds')
    .with(MIDDLEWARES)
    .run(async ({ assert }, { create }) => {
      const trx = createTransaction()
      stubPool(trx)
      const next = sandbox.stub().resolves()

      await create().handle(createCtx(), next)

      assert.isTrue(next.calledOnce)
      assert.isTrue(trx.rollback.notCalled)
    })

  test('{name} context rolls back when the exception handler handled an error')
    .with(MIDDLEWARES)
    .run(async ({ assert }, { create }) => {
      const trx = createTransaction()
      stubPool(trx)
      const ctx = createCtx()

      // next() resolves: the router already turned the exception into a response
      await create().handle(ctx, async () => {
        ctx.requestFailed = true
      })

      assert.isTrue(trx.rollback.calledOnce)
    })

  test('tenant context reuses the transaction of the auth context', async ({ assert }) => {
    const authDb = createTransaction()
    const pool = stubPool(createTransaction())
    const ctx = createCtx({ authDb })

    await new TenantContextMiddleware().handle(ctx, async () => {})

    assert.isTrue(pool.notCalled)
    assert.strictEqual(ctx.tenantDb, ctx.authDb)
    assert.equal(ctx.tenant?.id, 42)
    assert.isTrue(authDb.rawQuery.calledWith(sinon.match("'app.tenant_id'"), ['42']))
    assert.isTrue(authDb.rawQuery.calledWith(sinon.match("'app.user_id'"), ['7']))
  })

  test('admin context reuses the transaction of the auth context', async ({ assert }) => {
    const authDb = createTransaction()
    const pool = stubPool(createTransaction())
    const ctx = createCtx({ authDb })

    await new AdminContextMiddleware().handle(ctx, async () => {})

    assert.isTrue(pool.notCalled)
    assert.strictEqual(ctx.tenantDb, ctx.authDb)
    assert.isTrue(authDb.rawQuery.calledWith("SELECT set_config('app.user_id', '0', true)"))
  })

  test('tenant context treats an id that no tenant can have as missing: {$self}')
    .with(['2147483648', '99999999999999999999', '42abc', '-1', '0', 'abc'])
    .run(async ({ assert }, id) => {
      const pool = stubPool(createTransaction())
      const next = sandbox.stub().resolves()

      for (const request of [
        { header: () => id, cookie: () => undefined },
        { header: () => undefined, cookie: () => id },
      ]) {
        const badRequest = sandbox.stub()
        const ctx = { ...createCtx(), request, response: { badRequest } }

        await new TenantContextMiddleware().handle(ctx as never, next)

        assert.deepEqual(badRequest.args, [
          [{ error: 'TenantRequired', message: 'X-Tenant-ID header is required' }],
        ])
      }
      assert.isTrue(pool.notCalled)
      assert.isTrue(next.notCalled)
    })

  test('tenant context rejects a user who is not a member', async ({ assert }) => {
    stubPool(createTransaction(null))
    const ctx = createCtx()
    const next = sandbox.stub().resolves()

    await new TenantContextMiddleware().handle(ctx, next)

    assert.isTrue(ctx.response.forbidden.calledOnce)
    assert.isTrue(next.notCalled)
    assert.isUndefined(ctx.tenantDb)
  })
})
