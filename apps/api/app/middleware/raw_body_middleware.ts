import { inject } from '@adonisjs/core'
import BodyParser from '@adonisjs/core/bodyparser_middleware'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import getRawBody from 'raw-body'
import { paymentWebhooks } from '#constants/payment_webhooks'

@inject()
export default class RawBodyMiddleware {
  constructor(private readonly parser: BodyParser) {}

  async handle(ctx: HttpContext, next: NextFn): Promise<unknown> {
    if (!ctx.route || !Object.hasOwn(paymentWebhooks, ctx.route.pattern)) {
      return this.parser.handle(ctx, next)
    }

    try {
      // Read once regardless of Content-Type. Decoding the buffer preserves a signed BOM.
      const body = await getRawBody(ctx.request.request, {
        limit: 1024 * 1024,
        length: ctx.request.header('content-length'),
      })
      ctx.request.updateRawBody(body.toString('utf8'))
    } catch (error) {
      if (error instanceof Error && 'type' in error && error.type === 'entity.too.large') {
        ctx.request.request.resume()
        return ctx.response.status(413).json({
          error: 'PayloadTooLarge',
          message: 'Request body exceeds maximum allowed size',
        })
      }
      throw error
    }

    return next()
  }
}
