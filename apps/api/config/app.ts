import env from '#start/env'
import app from '@adonisjs/core/services/app'
import { defineConfig } from '@adonisjs/core/http'

/**
 * The configuration settings used by the HTTP server
 */
export const http = defineConfig({
  generateRequestId: true,
  allowMethodSpoofing: false,

  /**
   * Proxies whose X-Forwarded-* headers are believed. `request.ip()`, and with it
   * the rate limits and the audit trail, resolves the client address from this list.
   *
   * Loopback only by default: a client that reaches the API directly cannot choose
   * its own address. Never trust every address.
   */
  trustProxy: env.get('TRUST_PROXY', 'loopback'),

  /**
   * Enabling async local storage will let you access HTTP context
   * from anywhere inside your application.
   *
   * Required for automatic RLS context binding in BaseModel.
   */
  useAsyncLocalStorage: true,

  /**
   * Manage cookies configuration. The settings for the session id cookie are
   * defined inside the "config/session.ts" file.
   */
  cookie: {
    domain: '',
    path: '/',
    maxAge: '2h',
    httpOnly: true,
    secure: app.inProduction,
    sameSite: 'lax',
  },
})
