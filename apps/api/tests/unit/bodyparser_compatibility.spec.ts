import { PassThrough } from 'node:stream'
import BodyParserMiddleware from '@adonisjs/core/bodyparser_middleware'
import type { HttpContext } from '@adonisjs/core/http'
import { test } from '@japa/runner'
import config from '#config/bodyparser'
import RawBodyMiddleware from '#middleware/raw_body_middleware'

const values = { password: ' padded value ', spaces: '   ', empty: '' }
const expected = { ...values, empty: null }
const boundary = 'bodyparser-test-boundary'
const multipart =
  Object.entries(values)
    .map(
      ([name, value]) =>
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
    )
    .join('') + `--${boundary}--\r\n`

test.group('Body parser compatibility', () => {
  for (const [type, body] of [
    ['application/json', JSON.stringify(values)],
    ['application/x-www-form-urlencoded', new URLSearchParams(values).toString()],
    [`multipart/form-data; boundary=${boundary}`, multipart],
  ]) {
    test(`preserves nonempty field whitespace in ${type}`, async ({ assert }) => {
      const stream = Object.assign(new PassThrough(), {
        headers: { 'content-type': type, 'content-length': String(Buffer.byteLength(body)) },
      })
      const mediaType = type.split(';')[0]
      let parsed: unknown
      const context = {
        route: { pattern: '/api/v1/auth/login' },
        request: {
          request: stream,
          method: () => 'POST',
          url: () => '/api/v1/auth/login',
          hasBody: () => true,
          is: (types: string[]) => types.includes(mediaType),
          setInitialBody: (value: unknown) => {
            parsed = value
          },
          updateRawBody: () => {},
        },
      } as unknown as HttpContext

      const parser = new RawBodyMiddleware(new BodyParserMiddleware(config))
      const result = parser.handle(context, async () => {})
      stream.end(body)
      await result
      assert.deepEqual(parsed, expected)
    })
  }
})
