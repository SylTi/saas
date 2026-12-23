/*
|--------------------------------------------------------------------------
| Environment variables service
|--------------------------------------------------------------------------
|
| The `Env.create` method creates an instance of the Env service. The
| service validates the environment variables and also cast values
| to JavaScript data types.
|
*/

import { Env } from '@adonisjs/core/env'
import { encryptionMasterKey } from '#utils/env_rules'

export default await Env.create(new URL('../', import.meta.url), {
  NODE_ENV: Env.schema.enum(['development', 'production', 'test'] as const),
  PORT: Env.schema.number(),
  APP_KEY: Env.schema.string(),
  HOST: Env.schema.string({ format: 'host' }),
  LOG_LEVEL: Env.schema.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']),

  /*
  |----------------------------------------------------------
  | Application name and URL
  |----------------------------------------------------------
  */
  APP_NAME: Env.schema.string.optional(),
  APP_URL: Env.schema.string.optional(),

  /*
  |----------------------------------------------------------
  | Proxy trust and rate limiting
  |----------------------------------------------------------
  | TRUST_PROXY: comma-separated IPs, CIDR ranges or proxy-addr names (loopback,
  | linklocal, uniquelocal). Default: loopback. See config/app.ts
  | LIMITER_STORE: memory (default) or database. See config/limiter.ts
  */
  TRUST_PROXY: Env.schema.string.optional(),
  LIMITER_STORE: Env.schema.enum.optional(['memory', 'database'] as const),

  /*
  |----------------------------------------------------------
  | Variables for configuring database connection
  |----------------------------------------------------------
  */
  DB_HOST: Env.schema.string({ format: 'host' }),
  DB_PORT: Env.schema.number(),
  DB_USER: Env.schema.string(),
  DB_PASSWORD: Env.schema.string.optional(),
  DB_DATABASE: Env.schema.string(),
  // Restricted role the API connects as when DB_ENFORCE_RLS is on (also used by tests)
  DB_ENFORCE_RLS: Env.schema.boolean.optional(),
  DB_APP_USER: Env.schema.string.optional(),
  DB_APP_PASSWORD: Env.schema.string.optional(),
  // TLS to the database, and the CA certificate (PEM) when it is not a public one
  DB_SSL: Env.schema.boolean.optional(),
  DB_SSL_CA: Env.schema.string.optional(),

  /*
  |----------------------------------------------------------
  | Variables for configuring session package
  |----------------------------------------------------------
  */
  SESSION_DRIVER: Env.schema.enum(['cookie'] as const),

  /*
  |----------------------------------------------------------
  | Variables for OAuth providers
  |----------------------------------------------------------
  */
  GOOGLE_CLIENT_ID: Env.schema.string.optional(),
  GOOGLE_CLIENT_SECRET: Env.schema.string.optional(),
  GOOGLE_CALLBACK_URL: Env.schema.string.optional(),

  GITHUB_CLIENT_ID: Env.schema.string.optional(),
  GITHUB_CLIENT_SECRET: Env.schema.string.optional(),
  GITHUB_CALLBACK_URL: Env.schema.string.optional(),

  /*
  |----------------------------------------------------------
  | Variables for frontend URL (for redirects)
  |----------------------------------------------------------
  */
  FRONTEND_URL: Env.schema.string(),

  /*
  |----------------------------------------------------------
  | Variables for seed users (development only)
  |----------------------------------------------------------
  */
  SEED_ADMIN_EMAIL: Env.schema.string.optional(),
  SEED_USER_EMAIL: Env.schema.string.optional(),
  SEED_ADMIN_PASSWORD: Env.schema.string.optional(),
  SEED_USER_PASSWORD: Env.schema.string.optional(),

  /*
  |----------------------------------------------------------
  | Variables for Resend email service
  |----------------------------------------------------------
  */
  RESEND_API_KEY: Env.schema.string.optional(),
  MAIL_FROM_ADDRESS: Env.schema.string.optional(),
  MAIL_FROM_NAME: Env.schema.string.optional(),

  /*
  |----------------------------------------------------------
  | Payment provider selection
  |----------------------------------------------------------
  | Which payment provider to use: stripe, paddle, lemonsqueezy, polar
  | Default: stripe
  */
  PAYMENT_PROVIDER: Env.schema.enum.optional([
    'stripe',
    'paddle',
    'lemonsqueezy',
    'polar',
  ] as const),
  PAYMENT_WEBHOOK_TOLERANCE_SECONDS: Env.schema.number.optional(),

  /*
  |----------------------------------------------------------
  | Plugin recovery mode
  |----------------------------------------------------------
  */
  SAFE_MODE: Env.schema.boolean.optional(),

  /*
  |----------------------------------------------------------
  | Variables for Stripe payment provider
  |----------------------------------------------------------
  */
  STRIPE_SECRET_KEY: Env.schema.string.optional(),
  STRIPE_WEBHOOK_SECRET: Env.schema.string.optional(),
  STRIPE_PUBLISHABLE_KEY: Env.schema.string.optional(),

  /*
  |----------------------------------------------------------
  | Variables for Paddle payment provider
  |----------------------------------------------------------
  */
  PADDLE_API_KEY: Env.schema.string.optional(),
  PADDLE_WEBHOOK_SECRET: Env.schema.string.optional(),
  PADDLE_CLIENT_TOKEN: Env.schema.string.optional(),
  PADDLE_ENVIRONMENT: Env.schema.enum.optional(['sandbox', 'production'] as const),

  /*
  |----------------------------------------------------------
  | Variables for LemonSqueezy payment provider
  |----------------------------------------------------------
  */
  LEMONSQUEEZY_API_KEY: Env.schema.string.optional(),
  LEMONSQUEEZY_WEBHOOK_SECRET: Env.schema.string.optional(),
  LEMONSQUEEZY_STORE_ID: Env.schema.string.optional(),

  /*
  |----------------------------------------------------------
  | Variables for Polar payment provider
  |----------------------------------------------------------
  */
  POLAR_ACCESS_TOKEN: Env.schema.string.optional(),
  POLAR_WEBHOOK_SECRET: Env.schema.string.optional(),
  POLAR_ORGANIZATION_ID: Env.schema.string.optional(),

  /*
  |----------------------------------------------------------
  | Variables for signed user cookie (middleware optimization)
  |----------------------------------------------------------
  | Shared with the web server. Falls back to APP_KEY, with a warning in production:
  | the web server then holds the key that protects API sessions.
  */
  USER_COOKIE_SECRET: Env.schema.string.optional(),

  /*
  |----------------------------------------------------------
  | Variables for at-rest encryption (secrets, SSO configs)
  |----------------------------------------------------------
  | ENCRYPTION_MASTER_KEY: Dedicated key for encrypting sensitive data at rest.
  | - Must be at least 32 characters (or 32 bytes base64-encoded), checked at startup
  | - Falls back to APP_KEY if not set, with a warning in production
  | - For key rotation, use comma-separated keys: "newKey,oldKey"
  |   The first key is used for encryption, all keys are tried for decryption.
  */
  ENCRYPTION_MASTER_KEY: encryptionMasterKey,
})
