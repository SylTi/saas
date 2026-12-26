import { defineConfig } from '@adonisjs/shield'
import env from '#start/env'
import { isCsrfExemptRoute } from '#utils/csrf_exempt_routes'
import { isTokenAuthorization } from '#services/auth_tokens/token_route_access'

const shieldConfig = defineConfig({
  /**
   * CSP, X-Frame-Options, HSTS and X-Content-Type-Options are set by
   * security_headers_middleware, which also covers unmatched routes. Shield runs
   * after it and would overwrite its stricter values, so its guards stay off.
   */
  csp: {
    enabled: false,
  },
  xFrame: {
    enabled: false,
  },
  hsts: {
    enabled: false,
  },
  contentTypeSniffing: {
    enabled: false,
  },

  /**
   * Configure CSRF protection options. Refer documentation
   * to learn more
   */
  csrf: {
    enabled: env.get('NODE_ENV') !== 'test',
    // Payment webhooks, plus routes added with registerCsrfExemptRoute(), such as the public
    // plugin routes, which never act as the signed-in user.
    // A token request is authenticated by its token only, never by cookies.
    exceptRoutes: (ctx) =>
      isCsrfExemptRoute(ctx.route?.pattern, ctx.request.method()) ||
      isTokenAuthorization(ctx.request.header('authorization')),
    enableXsrfCookie: true, // Enable for SPA frontend to read CSRF token
    methods: ['POST', 'PUT', 'PATCH', 'DELETE'],
  },
})

export default shieldConfig
