import type { HttpContext } from '@adonisjs/core/http'
import type { PaymentProviderName } from '@saas/shared'
import PaymentService from '#services/payment_service'
import { createPaymentProvider } from '#services/providers/payment_provider_factory'
import logger from '@adonisjs/core/services/logger'

interface SignedWebhook {
  provider: PaymentProviderName
  /** Name of the provider in responses and logs */
  label: string
  signature: string | undefined
  /** Added to the log entry of a failed webhook */
  logDetails?: Record<string, unknown>
}

export default class WebhookController {
  /**
   * Handle Stripe webhooks
   * POST /api/v1/webhooks/stripe
   */
  async handleStripe(ctx: HttpContext): Promise<void> {
    const signature = ctx.request.header('stripe-signature')
    await this.receive(ctx, {
      provider: 'stripe',
      label: 'Stripe',
      signature,
      logDetails: { signature: signature?.substring(0, 20) + '...' },
    })
  }

  /**
   * Handle Paddle webhooks
   * POST /api/v1/webhooks/paddle
   */
  async handlePaddle(ctx: HttpContext): Promise<void> {
    const signature = ctx.request.header('paddle-signature')
    await this.receive(ctx, { provider: 'paddle', label: 'Paddle', signature })
  }

  /**
   * Handle LemonSqueezy webhooks
   * POST /api/v1/webhooks/lemonsqueezy
   */
  async handleLemonSqueezy(ctx: HttpContext): Promise<void> {
    const signature = ctx.request.header('x-signature')
    await this.receive(ctx, { provider: 'lemonsqueezy', label: 'LemonSqueezy', signature })
  }

  /**
   * Handle Polar webhooks
   * POST /api/v1/webhooks/polar
   */
  async handlePolar(ctx: HttpContext): Promise<void> {
    const webhookId = ctx.request.header('webhook-id')
    const webhookTimestamp = ctx.request.header('webhook-timestamp')
    const webhookSignature = ctx.request.header('webhook-signature')

    // Encode all three Standard Webhooks headers as pipe-delimited string
    // for the PaymentProvider interface that accepts a single signature param
    const signature =
      webhookSignature && `${webhookId ?? ''}|${webhookTimestamp ?? ''}|${webhookSignature}`
    await this.receive(ctx, { provider: 'polar', label: 'Polar', signature })
  }

  /**
   * Pass a webhook to its provider. Providers send an event again after any status outside 2xx.
   */
  private async receive(
    { request, response }: HttpContext,
    { provider, label, signature, logDetails }: SignedWebhook
  ): Promise<void> {
    try {
      const rawBody = request.raw()

      if (!rawBody) {
        return response.badRequest({
          error: 'InvalidPayload',
          message: 'Missing request body',
        })
      }

      if (!signature) {
        return response.badRequest({
          error: 'InvalidSignature',
          message: `Missing ${label} signature header`,
        })
      }

      const paymentService = new PaymentService(await createPaymentProvider(provider))
      const result = await paymentService.processWebhook(rawBody, signature)

      response.json({
        data: {
          received: true,
          processed: result.processed,
          eventType: result.eventType,
        },
        message: result.message,
      })
    } catch (error) {
      logger.error({ err: error, ...logDetails }, `${label} webhook processing failed`)

      return response.badRequest({
        error: 'WebhookError',
        message: 'Webhook processing failed',
      })
    }
  }
}
