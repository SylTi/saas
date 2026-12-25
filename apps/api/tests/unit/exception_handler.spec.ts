import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { Exception } from '@adonisjs/core/exceptions'
import type { HttpContext } from '@adonisjs/core/http'
import { ACTIONS } from '#constants/permissions'
import HttpExceptionHandler from '#exceptions/handler'
import { RbacDeniedError } from '#services/rbac_guard'
import { AuthzDeniedError } from '#exceptions/authz_errors'

class ProductionExceptionHandler extends HttpExceptionHandler {
  protected debug = false
}

class DevelopmentExceptionHandler extends HttpExceptionHandler {
  protected debug = true
}

async function createCtx(): Promise<HttpContext> {
  const ctx = await testUtils.createHttpContext()
  ctx.request.request.headers.accept = 'application/json'
  return ctx
}

const SQL_ERROR = 'select * from "users" where "id" = $1 - invalid input syntax for type uuid'

test.group('HttpExceptionHandler', () => {
  test('hides the message of an unexpected error in production', async ({ assert }) => {
    const ctx = await createCtx()

    await new ProductionExceptionHandler().handle(new Error(SQL_ERROR), ctx)

    assert.equal(ctx.response.getStatus(), 500)
    assert.deepEqual(ctx.response.getBody(), {
      error: 'InternalServerError',
      message: 'An unexpected error occurred',
      requestId: ctx.request.id(),
    })
    assert.isString(ctx.request.id())
  })

  test('hides the message of an exception with a 5xx status', async ({ assert }) => {
    const ctx = await createCtx()

    await new ProductionExceptionHandler().handle(new Exception(SQL_ERROR, { status: 503 }), ctx)

    assert.equal(ctx.response.getStatus(), 503)
    assert.notInclude(JSON.stringify(ctx.response.getBody()), 'users')
  })

  test('keeps the message of an expected 4xx error in production', async ({ assert }) => {
    const ctx = await createCtx()

    await new ProductionExceptionHandler().handle(
      new Exception('Row not found', { status: 404 }),
      ctx
    )

    assert.equal(ctx.response.getStatus(), 404)
    assert.equal(ctx.response.getBody().message, 'Row not found')
  })

  test('keeps the response of a denied permission in production', async ({ assert }) => {
    const ctx = await createCtx()

    await new ProductionExceptionHandler().handle(new RbacDeniedError([ACTIONS.TENANT_DELETE]), ctx)

    assert.equal(ctx.response.getStatus(), 403)
    assert.equal(ctx.response.getBody().error, 'RbacDenied')
  })

  test('a denied ability answers 403 with the ability and its resource', async ({ assert }) => {
    const ctx = await createCtx()

    await new ProductionExceptionHandler().handle(
      new AuthzDeniedError({ ability: 'notes.edit', resource: { type: 'note', id: 7 } }),
      ctx
    )

    assert.equal(ctx.response.getStatus(), 403)
    assert.deepEqual(ctx.response.getBody(), {
      error: 'AuthzDenied',
      message: 'Authorization denied for ability "notes.edit"',
      ability: 'notes.edit',
      resource: { type: 'note', id: 7 },
      namespace: 'notes',
    })
  })

  test('shows the message outside production', async ({ assert }) => {
    const ctx = await createCtx()

    await new DevelopmentExceptionHandler().handle(new Error(SQL_ERROR), ctx)

    assert.equal(ctx.response.getStatus(), 500)
    assert.equal(ctx.response.getBody().message, SQL_ERROR)
  })

  test('marks the request as failed so that its transaction is rolled back', async ({ assert }) => {
    const ctx = await createCtx()

    await new ProductionExceptionHandler().handle(new Exception('Nope', { status: 400 }), ctx)

    assert.isTrue(ctx.requestFailed)
  })
})
