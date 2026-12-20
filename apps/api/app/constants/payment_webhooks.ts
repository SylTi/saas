// Only these POST endpoints authenticate the original request body by signature.
export const paymentWebhooks = {
  '/api/v1/webhooks/stripe': 'handleStripe',
  '/api/v1/webhooks/paddle': 'handlePaddle',
  '/api/v1/webhooks/lemonsqueezy': 'handleLemonSqueezy',
  '/api/v1/webhooks/polar': 'handlePolar',
} as const
