import { defineConfig } from '@adonisjs/auth'
import { sessionGuard } from '@adonisjs/auth/session'
import type { InferAuthenticators, InferAuthEvents, Authenticators } from '@adonisjs/auth/types'
import type { HttpContext } from '@adonisjs/core/http'
import { RevocableSessionUserProvider } from '#services/session_user_provider'

const authConfig = defineConfig({
  default: 'web',
  guards: {
    web: sessionGuard({
      useRememberMeTokens: false,
      provider: new RevocableSessionUserProvider({
        model: () => import('#models/user'),
      }),
    }),
    // Plugin auth tokens whose kind declares routes. Loaded lazily: the guard imports models.
    token: {
      async resolver() {
        const { AuthTokenGuard } = await import('#services/auth_tokens/auth_token_guard')
        return (ctx: HttpContext) => new AuthTokenGuard(ctx)
      },
    },
  },
})

export default authConfig

/**
 * Inferring types from the configured auth
 * guards.
 */
declare module '@adonisjs/auth/types' {
  export interface Authenticators extends InferAuthenticators<typeof authConfig> {}
}
declare module '@adonisjs/core/types' {
  interface EventsList extends InferAuthEvents<Authenticators> {}
}
