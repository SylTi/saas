import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import {
  PluginAuthTokenIssueError,
  PluginTenantDisabledError,
  type JobsRegistrar,
  type PluginAuditService,
  type PluginAuthTokensService,
  type PluginHttpContext,
  type PluginHttpService,
  type PluginPlatformDb,
  type PluginRequestAuthToken,
  type RoutesRegistrar,
} from '@saas/plugins-core'
import { MCP_ENDPOINT, type CatalogueResult, type McpCatalogue } from '../catalogue.js'
import { checkAuthorization, redirectWith, type AuthorizationCheck } from './authorize.js'
import { createClientRegistry, readClientMetadata, RegistrationLimitError } from './clients.js'
import { connectPageUrl, oauthUrls, type OAuthUrls } from './config.js'
import { createGrantStore, type GrantStore, type TenantScope, type TokenOutcome } from './grants.js'
import { secretTenant } from './secrets.js'

/** The part of the host's HTTP context the OAuth routes read */
interface OAuthHttpContext {
  request: {
    qs(): Record<string, unknown>
    body(): unknown
    ip(): string
  }
  response: {
    status(code: number): { send(body: unknown): void }
    header(name: string, value: string): unknown
    redirect(url: string): void
    noContent(): void
  }
  params: Record<string, unknown>
  auth?: { user?: { id: number } }
  tenant?: { id: number }
  tenantDb?: unknown
  authToken?: PluginRequestAuthToken
}

export interface OAuthServerDeps {
  routes: RoutesRegistrar
  jobs: JobsRegistrar
  platformDb: PluginPlatformDb
  http: PluginHttpService
  authTokens: PluginAuthTokensService
  audit: PluginAuditService
  loadCatalogue(): Promise<CatalogueResult>
}

/** The configured OAuth server, or null while `APP_URL` or the catalogue is missing */
export interface OAuthServer {
  urls: OAuthUrls
  catalogue: McpCatalogue
  grants: GrantStore
}

/** The authorization parameters the connect page passes on */
const AUTHORIZE_PARAMS = [
  'response_type',
  'client_id',
  'redirect_uri',
  'code_challenge',
  'code_challenge_method',
  'state',
  'scope',
  'resource',
] as const

function http(ctx: unknown): OAuthHttpContext {
  return ctx as OAuthHttpContext
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function oauthError(
  ctx: OAuthHttpContext,
  status: number,
  error: string,
  description: string,
  extra: Record<string, unknown> = {}
): void {
  ctx.response.status(status).send({ error, error_description: description, ...extra })
}

function unavailable(ctx: OAuthHttpContext): void {
  oauthError(
    ctx,
    503,
    'temporarily_unavailable',
    'The MCP server is not configured: see the API logs'
  )
}

function sendCheckFailure(
  ctx: OAuthHttpContext,
  check: Exclude<AuthorizationCheck, { ok: true }>
): void {
  oauthError(
    ctx,
    400,
    check.error,
    check.description,
    check.redirectTo ? { redirectTo: check.redirectTo } : {}
  )
}

function scopeOf(ctx: OAuthHttpContext): TenantScope {
  return {
    db: ctx.tenantDb as TransactionClientContract,
    ctx: ctx as unknown as PluginHttpContext,
    tenantId: ctx.tenant!.id,
  }
}

export async function registerOAuthServer(deps: OAuthServerDeps): Promise<{
  /** The OAuth server, or null while it is not configured */
  server(): Promise<OAuthServer | null>
}> {
  const clients = createClientRegistry({
    platformDb: deps.platformDb,
    http: deps.http,
    allowLoopbackHttp: process.env.NODE_ENV !== 'production',
  })
  let grants: { catalogue: McpCatalogue; store: GrantStore } | null = null

  async function server(): Promise<OAuthServer | null> {
    const urls = oauthUrls()
    const result = await deps.loadCatalogue()
    if (!urls || !result.ok) return null
    const { catalogue } = result
    if (grants?.catalogue !== catalogue) {
      grants = {
        catalogue,
        store: createGrantStore({
          authTokens: deps.authTokens,
          audit: deps.audit,
          pluginId: catalogue.pluginId,
          kind: catalogue.kind,
        }),
      }
    }
    return { urls, catalogue, grants: grants.store }
  }

  function check(oauth: OAuthServer, params: Record<string, unknown>): Promise<AuthorizationCheck> {
    return checkAuthorization(params, {
      clients,
      kind: oauth.catalogue.kind,
      issuer: oauth.urls.issuer,
      resource: oauth.urls.resource,
    })
  }

  /** Run a token request in the transaction of the tenant its code or token names */
  async function inTenant(
    secret: string,
    callback: (scope: TenantScope) => Promise<TokenOutcome>
  ): Promise<TokenOutcome> {
    const tenantId = secretTenant(secret)
    if (tenantId === null)
      return { ok: false, error: 'invalid_grant', description: 'Unknown grant' }
    try {
      return await deps.platformDb.tenantTransaction(tenantId, (db, ctx) =>
        callback({ db: db as TransactionClientContract, ctx, tenantId })
      )
    } catch (error) {
      if (error instanceof PluginTenantDisabledError) {
        return { ok: false, error: 'invalid_grant', description: 'Unknown grant' }
      }
      if (error instanceof PluginAuthTokenIssueError) {
        return { ok: false, error: 'invalid_grant', description: error.message }
      }
      throw error
    }
  }

  const { routes } = deps
  const publicRoute = { public: true, tenantless: true }

  await routes.wellKnown('oauth-protected-resource', async (raw) => {
    const ctx = http(raw)
    const oauth = await server()
    const below = (ctx.params['*'] as string[] | undefined)?.join('/') ?? ''
    if (!oauth || (below !== '' && `/${below}` !== MCP_ENDPOINT)) {
      return ctx.response.status(404).send({ error: 'NotFound' })
    }
    ctx.response.status(200).send({
      resource: oauth.urls.resource,
      authorization_servers: [oauth.urls.issuer],
      scopes_supported: oauth.catalogue.kind.scopes.map(({ id }) => id),
      bearer_methods_supported: ['header'],
      resource_name: oauth.catalogue.serverName,
    })
  })

  await routes.wellKnown('oauth-authorization-server', async (raw) => {
    const ctx = http(raw)
    const oauth = await server()
    if (!oauth || ((ctx.params['*'] as string[] | undefined)?.length ?? 0) > 0) {
      return ctx.response.status(404).send({ error: 'NotFound' })
    }
    const { urls } = oauth
    ctx.response.status(200).send({
      issuer: urls.issuer,
      authorization_endpoint: urls.authorizationEndpoint,
      token_endpoint: urls.tokenEndpoint,
      registration_endpoint: urls.registrationEndpoint,
      revocation_endpoint: urls.revocationEndpoint,
      scopes_supported: oauth.catalogue.kind.scopes.map(({ id }) => id),
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    })
  })

  // RFC 7591: public clients only, whatever token_endpoint_auth_method they ask for
  await routes.post(
    '/public/oauth/register',
    async (raw) => {
      const ctx = http(raw)
      if (!(await server())) return unavailable(ctx)
      const metadata = readClientMetadata(ctx.request.body())
      if (!metadata.ok) return oauthError(ctx, 400, metadata.error, metadata.description)
      try {
        const client = await clients.register(metadata.client, ctx.request.ip())
        ctx.response.header('Cache-Control', 'no-store')
        ctx.response.status(201).send({
          client_id: client.clientId,
          client_id_issued_at: Math.floor(Date.now() / 1000),
          client_name: client.clientName,
          ...(client.clientUri && { client_uri: client.clientUri }),
          redirect_uris: client.redirectUris,
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        })
      } catch (error) {
        if (error instanceof RegistrationLimitError) {
          return oauthError(ctx, 429, 'invalid_request', error.message)
        }
        throw error
      }
    },
    publicRoute
  )

  // The browser lands here, then on the connect page of the web app, which shows any error.
  // Errors are never redirected from here: a client metadata document can list any redirect
  // URI, so that would be an open redirect (RFC 9700, section 4.11.2). The connect page
  // offers the way back to the client as a link the user must follow.
  await routes.get(
    '/public/oauth/authorize',
    async (raw) => {
      const ctx = http(raw)
      const connectPage = connectPageUrl()
      if (!(await server()) || !connectPage) return unavailable(ctx)
      const params = ctx.request.qs()
      const query = new URLSearchParams()
      for (const name of AUTHORIZE_PARAMS) {
        const value = text(params[name])
        if (value !== null) query.set(name, value)
      }
      ctx.response.redirect(`${connectPage}?${query}`)
    },
    publicRoute
  )

  // What the connect page shows: the client, the scopes offered, or the error
  await routes.get(
    '/public/oauth/authorize/check',
    async (raw) => {
      const ctx = http(raw)
      const oauth = await server()
      if (!oauth) return unavailable(ctx)
      const result = await check(oauth, ctx.request.qs())
      if (!result.ok) return sendCheckFailure(ctx, result)
      const { client, redirectUri, scopes } = result.request
      const redirect = new URL(redirectUri)
      ctx.response.header('Cache-Control', 'no-store')
      ctx.response.status(200).send({
        data: {
          client: {
            clientId: client.clientId,
            // Chosen by the client: the page also shows who publishes it and where it goes back
            clientName: client.clientName,
            clientUri: client.clientUri,
            // The host of a metadata document client_id; registered clients have a UUID
            metadataHost: URL.canParse(client.clientId) ? new URL(client.clientId).host : null,
            // Null for the private-use scheme of a native app, such as cursor://
            redirectOrigin: redirect.origin === 'null' ? null : redirect.origin,
            redirectScheme: redirect.protocol.slice(0, -1),
          },
          kind: {
            title: oauth.catalogue.kind.title,
            description: oauth.catalogue.kind.description,
          },
          // The page resolves the keys in the user's locale, falling back to the plain texts
          scopes: scopes.map(
            ({ id, label, labelKey, description, descriptionKey, required, defaultChecked }) => ({
              id,
              label,
              labelKey: labelKey ?? null,
              description: description ?? null,
              descriptionKey: descriptionKey ?? null,
              required: required === true,
              defaultChecked: defaultChecked !== false,
            })
          ),
        },
      })
    },
    publicRoute
  )

  // The signed-in user approves or denies, for the workspace of X-Tenant-ID
  await routes.post('/oauth/approve', async (raw) => {
    const ctx = http(raw)
    if (ctx.authToken) {
      return ctx.response.status(403).send({ error: 'Forbidden', message: 'Sign in to approve' })
    }
    const oauth = await server()
    if (!oauth) return unavailable(ctx)
    const body = record(ctx.request.body())
    const result = await check(oauth, body)
    if (!result.ok) return sendCheckFailure(ctx, result)
    const { request } = result
    const reply = (params: Record<string, string | null>): void => {
      ctx.response.header('Cache-Control', 'no-store')
      ctx.response.status(200).send({
        data: {
          redirectTo: redirectWith(request.redirectUri, {
            ...params,
            state: request.state,
            iss: oauth.urls.issuer,
          }),
        },
      })
    }

    if (body.approved !== true) {
      return reply({ error: 'access_denied', error_description: 'The user denied the access' })
    }
    const chosen = Array.isArray(body.scopes) ? body.scopes : []
    const offered = request.scopes.map(({ id }) => id)
    if (chosen.some((id) => !offered.includes(id as string))) {
      return ctx.response
        .status(422)
        .send({ error: 'ValidationError', message: 'A chosen scope was not offered' })
    }
    const scopes = request.scopes
      .filter(({ id, required }) => required === true || chosen.includes(id))
      .map(({ id }) => id)
    if (scopes.length === 0) {
      return ctx.response
        .status(422)
        .send({ error: 'ValidationError', message: 'Choose at least one permission' })
    }

    const code = await oauth.grants.createCode(scopeOf(ctx), ctx.auth!.user!.id, request, scopes)
    reply({ code })
  })

  await routes.post(
    '/public/oauth/token',
    async (raw) => {
      const ctx = http(raw)
      ctx.response.header('Cache-Control', 'no-store')
      ctx.response.header('Pragma', 'no-cache')
      const oauth = await server()
      if (!oauth) return unavailable(ctx)
      const body = record(ctx.request.body())
      const clientId = text(body.client_id)
      if (!clientId) return oauthError(ctx, 400, 'invalid_request', 'client_id is required')

      let outcome: TokenOutcome
      if (body.grant_type === 'authorization_code') {
        const code = text(body.code)
        if (!code) return oauthError(ctx, 400, 'invalid_request', 'code is required')
        outcome = await inTenant(code, (scope) =>
          oauth.grants.exchangeCode(scope, {
            code,
            clientId,
            redirectUri: body.redirect_uri,
            verifier: body.code_verifier,
            resource: body.resource,
          })
        )
      } else if (body.grant_type === 'refresh_token') {
        const refreshToken = text(body.refresh_token)
        if (!refreshToken)
          return oauthError(ctx, 400, 'invalid_request', 'refresh_token is required')
        outcome = await inTenant(refreshToken, (scope) =>
          oauth.grants.refresh(scope, { refreshToken, clientId, requested: text(body.scope) })
        )
      } else {
        return oauthError(
          ctx,
          400,
          'unsupported_grant_type',
          'Use authorization_code or refresh_token'
        )
      }

      if (!outcome.ok) return oauthError(ctx, 400, outcome.error, outcome.description)
      ctx.response.status(200).send(outcome.body)
    },
    publicRoute
  )

  // RFC 7009: the answer is the same whether the token was found or not
  await routes.post(
    '/public/oauth/revoke',
    async (raw) => {
      const ctx = http(raw)
      const oauth = await server()
      if (!oauth) return unavailable(ctx)
      const body = record(ctx.request.body())
      const token = text(body.token)
      const clientId = text(body.client_id)
      if (!token || !clientId) {
        return oauthError(ctx, 400, 'invalid_request', 'token and client_id are required')
      }
      const tenantId = secretTenant(token)
      if (tenantId !== null) {
        try {
          await deps.platformDb.tenantTransaction(tenantId, (db, tenantCtx) =>
            oauth.grants.revokeToken(
              { db: db as TransactionClientContract, ctx: tenantCtx, tenantId },
              token,
              clientId
            )
          )
        } catch (error) {
          if (!(error instanceof PluginTenantDisabledError)) throw error
        }
      }
      ctx.response.status(200).send('')
    },
    publicRoute
  )

  // The connected-assistants page: the signed-in user's own grants in the workspace
  await routes.get('/grants', async (raw) => {
    const ctx = http(raw)
    const oauth = await server()
    if (!oauth) return unavailable(ctx)
    const data = await oauth.grants.listUserGrants(scopeOf(ctx), ctx.auth!.user!.id)
    ctx.response.status(200).send({ data })
  })

  await routes.delete('/grants/:id', async (raw) => {
    const ctx = http(raw)
    const oauth = await server()
    if (!oauth) return unavailable(ctx)
    const id = Number(ctx.params.id)
    const revoked =
      Number.isInteger(id) &&
      id > 0 &&
      id <= 2_147_483_647 &&
      (await oauth.grants.revokeUserGrant(scopeOf(ctx), ctx.auth!.user!.id, id))
    if (!revoked)
      return ctx.response.status(404).send({ error: 'NotFound', message: 'No such grant' })
    ctx.response.noContent()
  })

  deps.jobs.register('mcp:cleanup', async (job) => {
    const oauth = await server()
    if (!oauth) return
    const { revoked } = await oauth.grants.cleanup({
      db: job.tenantDb as TransactionClientContract,
      ctx: job,
      tenantId: job.tenant.id,
    })
    job.logger.info({ revoked }, 'Expired MCP grants revoked')
  })

  return { server }
}
