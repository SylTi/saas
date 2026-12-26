import env from '#start/env'
import { defineConfig, services } from '@adonisjs/ally'
import type { HttpContext } from '@adonisjs/core/http'
import { VerifiedEmailGithubDriver } from '#services/verified_email_github_driver'
import { oauthProviders } from '#services/oauth_providers'

// A provider without credentials stays configured here, but the OAuth routes refuse it:
// see oauthProviders.enabled()
const allyConfig = defineConfig({
  google: services.google({
    ...oauthProviders.credentials('google'),
    callbackUrl: env.get(
      'GOOGLE_CALLBACK_URL',
      'http://localhost:3333/api/v1/auth/oauth/google/callback'
    ),
    scopes: ['email', 'profile'],
  }),
  github: (ctx: HttpContext) =>
    new VerifiedEmailGithubDriver(ctx, {
      ...oauthProviders.credentials('github'),
      callbackUrl: env.get(
        'GITHUB_CALLBACK_URL',
        'http://localhost:3333/api/v1/auth/oauth/github/callback'
      ),
      scopes: ['user:email'],
    }),
})

export default allyConfig

declare module '@adonisjs/ally/types' {
  interface SocialProviders extends InferSocialProviders<typeof allyConfig> {}
}
