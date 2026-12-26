import env from '#start/env'

/** Providers this API can sign in with (must match config/ally.ts) */
export const SUPPORTED_OAUTH_PROVIDERS = ['google', 'github'] as const

export type SupportedOAuthProvider = (typeof SUPPORTED_OAUTH_PROVIDERS)[number]

const CREDENTIAL_KEYS = {
  google: { clientId: 'GOOGLE_CLIENT_ID', clientSecret: 'GOOGLE_CLIENT_SECRET' },
  github: { clientId: 'GITHUB_CLIENT_ID', clientSecret: 'GITHUB_CLIENT_SECRET' },
} as const satisfies Record<SupportedOAuthProvider, { clientId: string; clientSecret: string }>

/**
 * Which OAuth providers the API offers. A provider is enabled only when both its
 * client id and its client secret are set: without them the provider refuses the sign-in.
 */
export const oauthProviders = {
  credentials(provider: SupportedOAuthProvider): { clientId: string; clientSecret: string } {
    const keys = CREDENTIAL_KEYS[provider]
    return {
      clientId: env.get(keys.clientId, '') ?? '',
      clientSecret: env.get(keys.clientSecret, '') ?? '',
    }
  },

  enabled(): SupportedOAuthProvider[] {
    return SUPPORTED_OAUTH_PROVIDERS.filter((provider) => {
      const { clientId, clientSecret } = oauthProviders.credentials(provider)
      return clientId.trim() !== '' && clientSecret.trim() !== ''
    })
  },

  isSupported(provider: string): provider is SupportedOAuthProvider {
    return (SUPPORTED_OAUTH_PROVIDERS as readonly string[]).includes(provider)
  },

  isEnabled(provider: string): provider is SupportedOAuthProvider {
    return (oauthProviders.enabled() as string[]).includes(provider)
  },
}
