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
import {
  DEFAULT_MAIL_PROVIDER,
  MAIL_PROVIDERS,
  assertMailSettings,
} from '#services/providers/mail/mail_settings'

const env = await Env.create(new URL('../', import.meta.url), {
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
  | Mail provider selection
  |----------------------------------------------------------
  | Which mail provider to use: resend, brevo, mailgun, postmark, sendgrid, ses, smtp
  | Default: resend. Its required variables are checked below.
  */
  MAIL_PROVIDER: Env.schema.enum.optional(MAIL_PROVIDERS),
  MAIL_FROM_ADDRESS: Env.schema.string.optional({ format: 'email' }),
  MAIL_FROM_NAME: Env.schema.string.optional(),

  /*
  |----------------------------------------------------------
  | Variables for each mail provider. The *_LIST_ID, *_SEGMENT_ID, *_LIST_ADDRESS and
  | *_CONTACT_LIST_NAME variables choose the contact list, SENDGRID_UNSUBSCRIBE_GROUP_ID
  | SendGrid's unsubscribe group (contacts are off without them)
  |----------------------------------------------------------
  */
  RESEND_API_KEY: Env.schema.string.optional(),
  RESEND_SEGMENT_ID: Env.schema.string.optional(),

  BREVO_API_KEY: Env.schema.string.optional(),
  BREVO_LIST_ID: Env.schema.number.optional(),

  MAILGUN_API_KEY: Env.schema.string.optional(),
  MAILGUN_DOMAIN: Env.schema.string.optional(),
  MAILGUN_REGION: Env.schema.enum.optional(['us', 'eu'] as const),
  MAILGUN_LIST_ADDRESS: Env.schema.string.optional(),

  POSTMARK_SERVER_TOKEN: Env.schema.string.optional(),
  POSTMARK_MESSAGE_STREAM: Env.schema.string.optional(),

  SENDGRID_API_KEY: Env.schema.string.optional(),
  SENDGRID_LIST_ID: Env.schema.string.optional(),
  SENDGRID_UNSUBSCRIBE_GROUP_ID: Env.schema.number.optional(),

  SES_REGION: Env.schema.string.optional(),
  SES_ACCESS_KEY_ID: Env.schema.string.optional(),
  SES_SECRET_ACCESS_KEY: Env.schema.string.optional(),
  SES_CONTACT_LIST_NAME: Env.schema.string.optional(),

  SMTP_HOST: Env.schema.string.optional({ format: 'host' }),
  SMTP_PORT: Env.schema.number.optional(),
  SMTP_SECURE: Env.schema.boolean.optional(),
  SMTP_USERNAME: Env.schema.string.optional(),
  SMTP_PASSWORD: Env.schema.string.optional(),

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
  | Variables for at-rest encryption (secrets)
  |----------------------------------------------------------
  | ENCRYPTION_MASTER_KEY: Dedicated key for encrypting sensitive data at rest.
  | - Must be at least 32 characters (or 32 bytes base64-encoded), checked at startup
  | - Falls back to APP_KEY if not set, with a warning in production
  | - For key rotation, use comma-separated keys: "newKey,oldKey"
  |   The first key is used for encryption, all keys are tried for decryption.
  */
  ENCRYPTION_MASTER_KEY: encryptionMasterKey,
})

// A production server without mail credentials or a sender address would drop every mail
assertMailSettings(env.get('NODE_ENV'), env.get('MAIL_PROVIDER', DEFAULT_MAIL_PROVIDER), (key) =>
  env.get(key)
)

export default env
