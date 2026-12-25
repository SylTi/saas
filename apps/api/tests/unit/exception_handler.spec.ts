import { test } from '@japa/runner'
import type { HttpContext } from '@adonisjs/core/http'
import HttpExceptionHandler from '#exceptions/handler'
import { AuthzDeniedError } from '#exceptions/authz_errors'

test.group('HttpExceptionHandler', () => {
  test('a denied ability answers 403 with the ability and its resource', async ({ assert }) => {
    let answer: { status: number; body: unknown } | undefined
    const ctx = {
      response: {
        forbidden: (body: unknown) => {
          answer = { status: 403, body }
        },
      },
    } as unknown as HttpContext

    await new HttpExceptionHandler().handle(
      new AuthzDeniedError({ ability: 'notes.edit', resource: { type: 'note', id: 7 } }),
      ctx
    )

    assert.deepEqual(answer, {
      status: 403,
      body: {
        error: 'AuthzDenied',
        message: 'Authorization denied for ability "notes.edit"',
        ability: 'notes.edit',
        resource: { type: 'note', id: 7 },
        namespace: 'notes',
      },
    })
  })
})
