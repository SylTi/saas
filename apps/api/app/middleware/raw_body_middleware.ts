import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { inject } from '@adonisjs/core'
import BodyParser from '@adonisjs/core/bodyparser_middleware'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import getRawBody from 'raw-body'
import bodyParserConfig from '#config/bodyparser'
import { paymentWebhooks } from '#constants/payment_webhooks'
import { removeAfterResponse } from '#utils/temporary_files'

@inject()
export default class RawBodyMiddleware {
  constructor(private readonly parser: BodyParser) {}

  async handle(ctx: HttpContext, next: NextFn): Promise<unknown> {
    if (!ctx.route || !Object.hasOwn(paymentWebhooks, ctx.route.pattern)) {
      return ctx.request.is(bodyParserConfig.multipart.types)
        ? this.handleUpload(ctx, next)
        : this.parser.handle(ctx, next)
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

  /**
   * The body parser writes the files of a multipart request to the temporary folder before any
   * other middleware runs, and never removes them. A parser of its own tells which files belong
   * to this request, also when the parsing fails halfway.
   */
  private async handleUpload(ctx: HttpContext, next: NextFn): Promise<unknown> {
    const { multipart } = bodyParserConfig
    const paths: string[] = []
    const tmpFileName = (): string => {
      const path = resolve(tmpdir(), multipart.tmpFileName?.() ?? randomUUID())
      paths.push(path)
      return path
    }
    const parser = new BodyParser({ ...bodyParserConfig, multipart: { ...multipart, tmpFileName } })

    try {
      return await parser.handle(ctx, next)
    } finally {
      if (paths.length > 0) {
        removeAfterResponse(ctx.response.response, paths)
      }
    }
  }
}
