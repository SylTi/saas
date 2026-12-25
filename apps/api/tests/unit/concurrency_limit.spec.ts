import { test } from '@japa/runner'
import { createConcurrencyLimit } from '#utils/concurrency_limit'

test.group('createConcurrencyLimit', () => {
  test('runs the calls above the limit in order, as places come free', async ({ assert }) => {
    const limit = createConcurrencyLimit(2)
    const started: number[] = []
    const calls = [0, 1, 2, 3].map((id) => {
      const { promise, resolve, reject } = Promise.withResolvers<number>()
      const result = limit(() => {
        started.push(id)
        return promise
      })
      return { result, resolve, reject }
    })
    assert.deepEqual(started, [0, 1])

    // A call that fails frees its place too
    calls[1].reject(new Error('failed'))
    await assert.rejects(() => calls[1].result, 'failed')
    assert.deepEqual(started, [0, 1, 2])

    calls[0].resolve(0)
    calls[2].resolve(2)
    calls[3].resolve(3)
    assert.deepEqual(
      await Promise.all([calls[0].result, calls[2].result, calls[3].result]),
      [0, 2, 3]
    )

    // Every place is free again
    await Promise.all([limit(async () => started.push(4)), limit(async () => started.push(5))])
    assert.deepEqual(started, [0, 1, 2, 3, 4, 5])
  })
})
