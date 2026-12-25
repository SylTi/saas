import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { RouterFactory } from '@adonisjs/core/factories/http'
import HttpExceptionHandler from '#exceptions/handler'
import { databaseIdMatcher } from '#utils/route_id'

test.group('databaseIdMatcher', () => {
  function matchId(id: string): Record<string, unknown> | undefined {
    const router = new RouterFactory().create()
    router.get('/tiers/:id', async () => {}).where('id', databaseIdMatcher)
    router.commit()
    return router.match(`/tiers/${id}`, 'GET', false)?.params
  }

  test('gives the id as a number: {id}')
    .with([
      { id: '1', expected: 1 },
      { id: '007', expected: 7 },
      { id: '2147483647', expected: 2147483647 },
    ])
    .run(({ assert }, { id, expected }) => {
      assert.deepEqual(matchId(id), { id: expected })
    })

  test('refuses {$self} with the standard 404 response')
    .with(['abc', '12abc', '1.5', '-1', '1e3', '2147483648', '99999999999999999999'])
    .run(async ({ assert }, id) => {
      const req = new IncomingMessage(new Socket())
      req.method = 'GET'
      req.url = `/tiers/${id}`
      const ctx = await testUtils.createHttpContext({ req })

      let error: unknown
      try {
        matchId(id)
      } catch (thrown) {
        error = thrown
      }
      assert.exists(error)
      await new HttpExceptionHandler().handle(error, ctx)

      assert.equal(ctx.response.getStatus(), 404)
      assert.deepEqual(ctx.response.getBody(), {
        error: 'NotFound',
        message: `Cannot GET:/tiers/${id}`,
      })
    })
})
