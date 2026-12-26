# Plugin Development Guide

This guide explains how to develop plugins for the SaaS platform.

## Plugin Tiers

The plugin system has two tiers:

| Tier | Name | Access Level | Description |
|------|------|-------------|-------------|
| A | UI Plugins | Unprivileged | Filters/slots for UI, no server routes, no database |
| B | App Plugins | Moderately Privileged | Routes under `/api/v1/apps/{pluginId}`, own tables, background jobs |

## Getting Started

### 1. Create Plugin Directory Structure

```bash
# For a Tier A plugin (UI only)
mkdir -p plugins/my-plugin/src

# For a Tier B plugin (with database)
mkdir -p plugins/my-plugin/{src,dist,database/migrations}
```

### 2. Create package.json

```json
{
  "name": "@plugins/my-plugin",
  "version": "1.0.0",
  "type": "module",
  "main": "./dist/server.js",
  "exports": {
    ".": "./dist/server.js",
    "./plugin.meta.json": "./plugin.meta.json"
  },
  "scripts": {
    "build": "tsc"
  }
}
```

### 3. Create plugin.meta.json

This is the most important file - it declares your plugin's metadata and capabilities.

```json
{
  "pluginId": "my-plugin",
  "packageName": "@plugins/my-plugin",
  "version": "1.0.0",
  "tier": "B",
  "displayName": "My Plugin",
  "description": "A sample plugin",
  "requestedCapabilities": [
    { "capability": "app:routes", "reason": "Serve API endpoints" },
    { "capability": "app:db:read", "reason": "Read data" },
    { "capability": "app:db:write", "reason": "Write data" }
  ],
  "migrations": {
    "dir": "./database/migrations",
    "schemaVersion": 1
  },
  "tables": [
    { "name": "plugin_my_plugin_data", "hasTenantId": true }
  ],
  "authzNamespace": "my-plugin.",
  "routePrefix": "/api/v1/apps/my-plugin"
}
```

Rules checked when the manifest is loaded:

- `pluginId` uses lowercase letters and digits, with single `-` or `_` separators.
- `pluginId` and `packageName` match the entry in `packages/config`. Otherwise the plugin is skipped and its migrations do not run.
- `authzNamespace` of a Tier B plugin is exactly `{pluginId}.`.

### Auth Tokens (Integrations)

If your plugin needs user-generated integration tokens (e.g., MCP, browser extensions),
declare them in `plugin.meta.json`. The core `/api/v1/auth-tokens` endpoints will enforce
these allowlists for `kind` and `scopes`.

```json
{
  "authTokens": {
    "kinds": [
      {
        "id": "integration",
        "title": "Integration tokens",
        "description": "Tokens for external clients",
        "createTitle": "Create integration token",
        "createDescription": "Generate a token for external tools.",
        "emptyMessage": "No integration tokens created yet.",
        "revokeMessage": "This immediately disconnects clients using this token.",
        "scopes": [
          { "id": "my-plugin:read", "label": "Read", "defaultChecked": true },
          { "id": "my-plugin:write", "label": "Write" }
        ]
      }
    ]
  }
}
```

**Consuming tokens in your plugin (server-side):**

```typescript
import type { ServerPluginContext } from '@saas/plugins-core'

export function register({ routes, authTokens }: ServerPluginContext): void {
  routes.post('/mcp/search', async (ctx) => {
    const token = ctx.request.header('authorization')?.replace('Bearer ', '')
    if (!token) {
      return ctx.response.status(401).send({ error: 'Unauthorized', message: 'Missing token' })
    }

    const result = await authTokens.validateToken({
      tokenValue: token,
      kind: 'integration',
      requiredScopes: ['my-plugin:read'],
    })

    if (!result.valid) {
      return ctx.response.status(401).send({ error: 'Unauthorized', message: result.error })
    }

    // result.tenantId / result.userId are available here
    // ...
  })
}
```

## Plugin Capabilities

Plugins are trusted code: they run in the API process and can reach anything it can. Capabilities are guard rails that catch mistakes, not a sandbox. Review the code of a plugin before you install it.

The host refuses these uses when the capability is not declared:

- Listening to `notification:deliver` without `app:db:read`.
- Listening to a navigation or dashboard UI hook without its `ui:filter:*` capability.
- Registering a job without `app:jobs`.
- Sending a request through `http` without `app:http`.
- Using the request database client (`ctx.tenantDb`) without `app:db:read` or `app:db:write`. The two are not told apart.
- Listening to a server action hook from a Tier A plugin.

A refusal during boot quarantines the plugin (see [Quarantine](#quarantine)).

### Tier A Capabilities (UI Only)

| Capability | Description |
|------------|-------------|
| `ui:filter:nav` | Add items to navigation menu |
| `ui:filter:dashboard` | Add widgets to dashboard |
| `ui:slot:header` | Insert content in header |
| `ui:slot:sidebar` | Insert content in sidebar |
| `ui:slot:footer` | Insert content in footer |

### Tier B Capabilities (App Plugins)

| Capability | Description |
|------------|-------------|
| `app:routes` | Register API routes |
| `app:db:read` | Read from plugin tables |
| `app:db:write` | Write to plugin tables |
| `app:jobs` | Register background jobs (see [Background Jobs](#background-jobs-appjobs)) |
| `app:http` | Send requests to external URLs (see [Outbound HTTP Requests](#outbound-http-requests-apphttp)) |
| `app:authz` | Register authorization resolver |
| `app:billing:read` | Read the current tenant's subscription tier (`billing.getSubscription`) |
| `app:billing:purchase` | Sell declared one-off purchasables, fulfil them and claw back refunds (`billing.*Purchase*`) |

## Database Tables

### Table Naming

All plugin tables **MUST** be prefixed with `plugin_{pluginId}_`:

```
plugin_notes_notes        ✅ Correct
plugin_notes_categories   ✅ Correct
notes_items               ❌ Wrong - missing prefix
```

### Tenant Isolation (Required)

Every plugin table **MUST**, except the [platform tables](#platform-tables-tier-c) of a Tier C plugin:

1. Have a `tenant_id` column of type INTEGER
2. Have `tenant_id` as NOT NULL
3. Have a foreign key to `tenants(id)`
4. Have RLS enabled and forced
5. Call `app.apply_tenant_rls()` and `app.assert_tenant_scoped_table()`

Example migration:

```typescript
async up(): Promise<void> {
  this.schema.createTable('plugin_my_plugin_items', (table) => {
    table.increments('id').primary()
    table
      .integer('tenant_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('tenants')
      .onDelete('CASCADE')
    // ... other columns
  })

  // Apply RLS
  await this.db.rawQuery(
    `SELECT app.apply_tenant_rls('plugin_my_plugin_items'::regclass);`
  )

  // Verify RLS (fails if invariants violated)
  await this.db.rawQuery(
    `SELECT app.assert_tenant_scoped_table('plugin_my_plugin_items'::regclass);`
  )
}
```

List every table in the manifest `tables`. When the API boots, after the schema version
check, it runs `app.assert_tenant_scoped_table()` on each of them, except those the main-app
also lists in `globalTables` (other tiers cannot declare global tables: theirs are checked).
A table that is missing or not tenant-scoped (no `tenant_id NOT NULL`, RLS not enabled or
not forced, no policy) stops the API in production. In development and
test the boot goes on and logs an `ERROR` naming the plugin, the table and what is wrong.
Ace commands such as `node ace migration:run` do not boot plugins, so they still work on a
fresh database.

### Platform Tables (Tier C)

Some data belongs to whoever runs the app, not to a workspace: the OAuth clients registered
with an MCP server, the leads captured on a public page. A Tier C plugin declares such a table
with `"scope": "platform"`, and requests `core:db:platform` to reach it:

```json
{
  "tier": "C",
  "requestedCapabilities": [
    { "capability": "core:db:platform", "reason": "Store the registered OAuth clients" }
  ],
  "tables": [
    { "name": "plugin_my-plugin_items", "hasTenantId": true },
    { "name": "plugin_my-plugin_clients", "scope": "platform" }
  ]
}
```

Manifest validation refuses `"scope": "platform"` in a Tier A, Tier B or main-app plugin, a
platform table that declares `hasTenantId`, and platform tables without `core:db:platform`.
Every other table keeps the tenant rules above.

A platform table has no `tenant_id` requirement. Its migration calls
`app.apply_platform_rls()` with the table and the plugin ID, then checks the result:

```typescript
async up(): Promise<void> {
  this.schema.createTable('plugin_my-plugin_clients', (table) => {
    table.increments('id').primary()
    table.string('client_id').notNullable().unique()
    // ... other columns
  })

  await this.db.rawQuery(
    `SELECT app.apply_platform_rls('"plugin_my-plugin_clients"'::regclass, 'my-plugin');`
  )
  await this.db.rawQuery(
    `SELECT app.assert_platform_table('"plugin_my-plugin_clients"'::regclass, 'my-plugin');`
  )
}
```

`app.apply_platform_rls()` enables and forces RLS, and creates a single policy that lets rows
through only when the transaction is the platform context of that plugin. The API opens that
context in the transactions of `platformDb`, and nowhere else. A tenant request (`ctx.tenantDb`),
a job's `tenantDb`, the system identity of the core (`app.user_id = 0`) and the platform client
of another plugin read nothing from the table and cannot write to it.

At boot, the check described above runs `app.assert_platform_table()` on each platform table
instead of the tenant check. It fails when the table is missing, RLS is not enabled or not
forced, no policy admits the platform context of the plugin, or a permissive policy admits
anything else, such as a policy that lets the runtime role read without that context.
Restrictive policies are accepted: they can only take rows away. Like the tenant check, a
failure stops the API in production and is logged elsewhere.

`register()` receives `platformDb`. It is `null` unless the plugin is Tier C and was granted
`core:db:platform`, like the facades of `core`:

```typescript
import type { ServerPluginContext } from '@saas/plugins-core'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

export function register({ routes, platformDb }: ServerPluginContext): void {
  routes.post(
    '/public/oauth/register',
    async (ctx) => {
      const client = await platformDb!.transaction(async (trx) => {
        const db = trx as TransactionClientContract
        const { rows } = await db.rawQuery(
          'INSERT INTO "plugin_my-plugin_clients" (client_id) VALUES (?) RETURNING id, client_id',
          [crypto.randomUUID()]
        )
        return rows[0]
      })
      ctx.response.created(client)
    },
    { public: true, tenantless: true }
  )
}
```

`platformDb` is not bound to a request. It works on `tenantless` routes, in
[tenantless listeners](#tenantless-listeners) and in [jobs](#background-jobs-appjobs), and on
any other route. Each `transaction()` is committed when the callback returns and rolled back
when it throws. Its transaction sees no tenant and no user, so it reaches no tenant row: keep
using `ctx.tenantDb` or `job.tenantDb` for those. Both commit separately.

It takes a connection from a pool of four shared by every plugin, apart from the connections
of requests and jobs. Keep the callback short: do not nest calls, and do not await an outbound
request or anything else than its queries in it.

As everywhere, plugins are trusted code and this is a guard rail, not a sandbox: do not set
`app.platform_plugin` yourself, as you do not set `app.user_id`.

### Schema Versioning

Each plugin tracks its schema version in `plugin_db_state`. The final migration of each release must bump the version using the core helper:

```typescript
// 003_bump_schema_version.ts
import { BaseSchema } from '@adonisjs/lucid/schema'
import { setPluginSchemaVersion } from '#services/plugins/schema_version_helper'

export default class extends BaseSchema {
  async up(): Promise<void> {
    // Use the core helper to set schema version
    await setPluginSchemaVersion('my-plugin', 1, this.db)
  }

  async down(): Promise<void> {
    // Reset to previous version or 0
    await setPluginSchemaVersion('my-plugin', 0, this.db)
  }
}
```

> **Important:** Always use the `setPluginSchemaVersion()` helper instead of raw SQL.
> This ensures consistent schema version tracking and enables boot-time compatibility checks.

## Server Entrypoint

Create `src/server.ts` with a `register` function:

```typescript
import type { ServerPluginContext } from '@saas/plugins-core'

export function register(context: ServerPluginContext): void {
  const { routes } = context

  routes.get('/items', async (ctx) => {
    // List items
    ctx.response.json({ data: [] })
  })

  routes.post('/items', async (ctx) => {
    // Create item
    ctx.response.created({ data: { id: 1 } })
  })
}
```

Register every route during `register()`. Routes are mounted once it succeeds, and a later registration is refused.

### Route Options

The third argument of `routes.get()` and the other methods accepts:

| Option | Effect |
|--------|--------|
| `requiredFeatures: string[]` | The route answers `403` when one of these plugin features is disabled for the tenant |
| `public: true` | Reachable without signing in. The request must name a valid tenant, or it gets `400` `TenantRequired`. If that tenant has not enabled the plugin, it gets `403` `PluginDisabled`. The checked tenant is `ctx.plugin.tenantId`. See [Public Tenant Routes](#public-tenant-routes) |
| `public: true, tenantless: true` | Public route that serves no tenant. The handler gets neither a tenant nor a `tenantDb`, and must check by itself any tenant it looks up, with [`pluginState.isEnabledForTenant()`](#tenantless-listeners) |

Private routes accept 300 requests per minute per user, and public routes 20 per minute per IP address. Above that the caller gets `429`.

### Uploaded Files

A `multipart/form-data` request is read before your handler runs, and before the checks that may refuse it. Its files are in the temporary folder of the system, and `file.tmpPath` is the path of each one. The core removes them when the request ends, whether it succeeds, fails or the client leaves. To keep a file, move it with `file.move()` or store its content before the handler ends. A background job cannot read `tmpPath`.

### Public Tenant Routes

A `public: true` route runs like a private one, in a transaction bound to the tenant that is rolled back when the handler throws. The visitor is unknown, even when signed in: `ctx.tenant` is absent and there is no acting user.

Without a user, `tenantDb` only reaches rows that belong to the tenant. In the core tables this also hides the rows that depend on who is asking: `tenants`, the tenant's own row included, and `login_history`. Use `app_get_tenant_public(id)` to read the name and slug of a tenant. The same applies to the `tenantDb` of [background jobs](#background-jobs-appjobs). Do not set `app.user_id` to `0` yourself: that is the identity of the system, and it opens these tables for every tenant.

Keep the handler short. It holds a database connection until it ends, and one API process runs at most five public tenant routes at a time: the others wait. Do not await `http.request()`, `http.assertUrlAllowed()` or any other slow call in it. Store the work, and do it in a [background job](#background-jobs-appjobs).

| Available | Refused with `PluginActorRequiredError` |
|-----------|------------------------------------------|
| `ctx.tenantDb`: the request transaction. Do not open your own: the request would hold two connections | `core.forRequest(ctx).users` |
| `core.forRequest(ctx).hooks` | `core.forRequest(ctx).permissions` |
| `core.forRequest(ctx).notifications`: the recipient must be a member of the tenant | `core.forRequest(ctx).resources` (`getRegisteredTypes()` works) |
| `audit.record(ctx, ...)`: the actor is the plugin | `authTokens` |
| `featurePolicy`, `entitlements` | |

The usual capabilities still apply: a facade without its capability is `null`, and `ctx.tenantDb` needs `app:db:read` or `app:db:write`. `billing` refuses public routes with `E_BILLING_UNTRUSTED_CONTEXT`. If you let a `PluginActorRequiredError` propagate, the host answers `403` with `E_PLUGIN_ACTOR_REQUIRED`.

On a `tenantless` route every facade is `null` and `audit` throws.

### Quarantine

A plugin that fails to boot (invalid manifest, error thrown by `register()`, refused capability, navigation or resource type collision) is quarantined. The API starts without it, removes what it had registered, and answers `503` `PluginQuarantined` when its public or private routes are called. The reason is in the startup logs.

Navigation is checked for collisions in a limited number of plan, role and plugin combinations. `PLUGIN_NAV_VALIDATION_MAX_CONTEXTS` raises that limit; when it is reached, the API logs a warning and starts.

## Outbound HTTP Requests (`app:http`)

`register()` receives an `http` service (`PluginHttpService` from `@saas/plugins-core`). Use it instead of `fetch` for every URL that a tenant or a user can choose: a check made before a separate `fetch` can be bypassed by a host name whose address changes in between.

```typescript
import { OutboundRequestError, type ServerPluginContext } from '@saas/plugins-core'

export function register({ http }: ServerPluginContext): void {
  async function deliver(url: string, payload: string): Promise<'done' | 'retry' | 'give-up'> {
    try {
      const response = await http.request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: payload,
        timeoutMs: 5000,
      })
      return response.ok ? 'done' : 'retry'
    } catch (error) {
      if (error instanceof OutboundRequestError && error.code === 'E_OUTBOUND_REFUSED') {
        return 'give-up'
      }
      return 'retry'
    }
  }
}
```

The service:

- accepts `http:` and `https:` URLs without credentials. A plugin that only wants `https:` checks that itself.
- refuses the ports 21, 22, 23, 25, 465, 587, 6379 and 11211 (FTP, SSH, Telnet, SMTP, Redis, Memcached).
- resolves the name once, refuses it if any address is not public (loopback, private, link-local, carrier-grade NAT, multicast, reserved, cloud metadata), and connects to the addresses it checked. Outside production, `http://localhost`, `http://127.0.0.1` and `http://[::1]` are accepted.
- waits 5 seconds at most for the name to resolve, then fails with `E_OUTBOUND_NETWORK`.
- does not follow redirects: you get the 3xx response.
- limits the whole exchange to `timeoutMs` (10 seconds by default, 60 at most).
- reads at most `maxResponseBytes` of the body (1 MiB by default, 10 MiB at most). A longer body is cut and `truncated` is `true`.
- ignores the headers that frame the connection, such as `Host`, `Content-Length` and `Transfer-Encoding`, and asks for an uncompressed body.

`response` has `status`, `ok` (2xx), `headers` (lower-case names), `body` (text) and `truncated`. Any status is a response, not an error. Without a response, the call rejects with an `OutboundRequestError`:

| `code` | Meaning |
|--------|---------|
| `E_OUTBOUND_REFUSED` | The rules above refuse the request. Retrying the same request does not help |
| `E_OUTBOUND_TIMEOUT` | No complete response in time |
| `E_OUTBOUND_NETWORK` | Name resolution, connection or TLS failure |

`http.assertUrlAllowed(url)` makes the same checks without sending anything, to validate a URL when it is saved. Send with `http.request()` afterwards all the same: the address can change.

## Background Jobs (`app:jobs`)

Register jobs in `register()`:

```typescript
export function register({ jobs }: ServerPluginContext): void {
  jobs.register('my-plugin:cleanup', async (job) => {
    const db = job.tenantDb as TransactionClientContract
    const { rows } = await db.rawQuery(
      `DELETE FROM plugin_my_plugin_items WHERE tenant_id = ? AND expires_at < NOW() RETURNING id`,
      [job.tenant.id]
    )
    job.logger.info({ deleted: rows.length }, 'Expired items deleted')
  })
}
```

A run calls the handler once for each tenant that has the plugin enabled, for up to 4 tenants at the same time. The handler receives a `PluginJobContext`:

| Property | Content |
|----------|---------|
| `jobName` | The name of the job |
| `tenant.id` | The tenant of this call |
| `tenantDb` | Transaction bound to that tenant. Needs `app:db:read` or `app:db:write` |
| `plugin.state.config` | The configuration of the plugin for that tenant |
| `logger` | `info`, `warn` and `error`. Every line names the plugin, the job and the tenant |

`core.forRequest(job)`, `featurePolicy` and `audit` accept the job context like a route context. `billing` and `authTokens` refuse it, because no user is signed in.

- Make the handler idempotent: **the same work can run more than once**. The database work of a call is only kept when the handler returns and its transaction commits. After an error, the time limit, a crash or a deploy it is rolled back, the count of attempts included, but a request already sent stays sent, and the next run sends it again. Give each request an identifier that stays the same when it is repeated, so that the receiver can recognise it, and keep batches small.
- Calls for different tenants run in parallel in the same process, in random order. Do not keep the state of a call in a module variable, and do not count on another tenant having run before.
- Let errors propagate. The host rolls back the work for that tenant, logs the error and goes on with the next tenant. If you catch a database error, the transaction is lost without a trace.
- Two runs of a job do not overlap, even with several servers. There are two rare exceptions: a handler that passed its time limit can still be executing, and a run that loses the database connection of its lock does not interrupt the tenants in progress. It can run at any time and more than once a day, so select the work that is due instead of assuming a schedule.
- Keep each call short: it holds a database connection and a transaction. The host turns off `idle_in_transaction_session_timeout` for that transaction, so it can wait for an outbound request.
- One call may take 2 minutes. After that it counts as failed for that tenant, and the host stops waiting for the handler, closes the connection of its `tenantDb` (its work is rolled back) and goes on with the next tenant. Process large amounts in small batches. JavaScript cannot stop the handler's own code: whatever else it does, such as sending requests, goes on until the command exits. A handler that never gives control back, such as an endless loop, blocks the command itself, and no limit applies.
- The host waits for the hooks and audit events that a handler starts, within the same limit, even if the handler does not await them. It cannot see other promises: await them.
- A name can be registered once per plugin. A second registration quarantines the plugin.
- Like the rest of `register()`, jobs need `app:routes` to be granted: the host does not call `register()` without it.

The API process does not run jobs. The operator starts them with a command, from a scheduler (see "Tâches planifiées des plugins" in the README). Document how often yours should run:

```bash
cd apps/api
node ace plugins:run-jobs                                # Every job of every plugin
node ace plugins:run-jobs my-plugin                      # Every job of one plugin
node ace plugins:run-jobs my-plugin my-plugin:cleanup    # One job
```

The command loads the plugins and calls `register()`, but does not fire `app:boot`, `app:ready` or `app:shutdown`.

## Billing (Subscription Tier and One-off Purchases)

`register()` receives a `billing` service (`PluginBillingService` from `@saas/plugins-core`). Request-scoped methods only accept the `ctx` the host passes to your route handler; a hand-built context is rejected (`E_BILLING_UNTRUSTED_CONTEXT`). Errors are `PluginBillingError`s; if you let one propagate, the host answers with its HTTP status and `{ error, message }`.

### Reading the tenant's plan (`app:billing:read`)

```typescript
routes.get('/limits', async (ctx) => {
  const subscription = await billing.getSubscription(ctx)
  // { tier: { slug, name, level, isFree }, source: 'subscription' | 'default', expiresAt }
  const plan = PLAN_BY_TIER_SLUG[subscription.tier.slug] ?? 'starter'
  ctx.response.json({ data: { plan } })
})
```

`source: 'default'` means the tenant has no active, unexpired subscription and is on the host free tier, or on "No plan" (also `isFree: true`, slug `free`, level 0) when the administrator removed the free tier. Map tier slugs (or `level`) to your plugin's plans in your own config.

### Selling one-off purchases (`app:billing:purchase`)

1. Declare the SKUs in `plugin.meta.json`:

   ```json
   {
     "requestedCapabilities": [
       { "capability": "app:billing:purchase", "reason": "Sell credit packs" }
     ],
     "purchasables": [
       { "sku": "credits-500", "displayName": "500 credits", "description": "One-off pack" }
     ]
   }
   ```

   SKUs are lowercase letters and digits with `.`, `_` or `-` separators (64 characters max).

2. An admin maps each SKU to a one-time provider price with `POST /api/v1/admin/purchasable-prices` (see `docs/API.md`).

3. List the offers and start a checkout from your routes:

   ```typescript
   routes.get('/credit-packs', async (ctx) => {
     ctx.response.json({ data: await billing.listPurchasables(ctx) })
   })

   routes.post('/credit-packs/:sku/checkout', async (ctx) => {
     const session = await billing.createPurchaseCheckout(ctx, {
       sku: ctx.params.sku,
       successUrl: `${FRONTEND_URL}/apps/my-plugin/credits?purchase=success`,
       cancelUrl: `${FRONTEND_URL}/apps/my-plugin/credits`,
     })
     ctx.response.json({ data: session }) // redirect the browser to session.url
   })
   ```

   The caller needs the tenant's billing-manage permission, and both URLs must use the application origin (`FRONTEND_URL`).

4. Fulfil completed purchases:

   ```typescript
   billing.onPurchaseCompleted(async (purchase, { tenantDb }) => {
     const credits = CREDITS_BY_SKU[purchase.sku]
     await tenantDb.rawQuery(
       `UPDATE plugin_myplugin_credit_balances
           SET purchased_credits = purchased_credits + ?
         WHERE tenant_id = ?`,
       [credits, purchase.tenantId]
     )
   })
   ```

   The handler runs inside the payment webhook's transaction, with RLS bound to `purchase.tenantId`. There is no acting user, so `tenantDb` has the same limits as on a [public route](#public-tenant-routes). Write through `tenantDb` and let errors propagate. If the handler throws (or no handler is registered), the purchase is not recorded, the webhook fails, and the provider retries. Each payment is fulfilled at most once (unique on provider + payment ID). Do not call external services from the handler, because it can run again after a rollback.

5. Claw back refunds:

   ```typescript
   import { computeRefundClawback } from '@saas/plugins-core'

   billing.onPurchaseRefunded(async (refund, { tenantDb }) => {
     const credits = computeRefundClawback(CREDITS_BY_SKU[refund.purchase.sku], refund)
     await tenantDb.rawQuery(
       `UPDATE plugin_myplugin_credit_balances
           SET purchased_credits = GREATEST(purchased_credits - ?, 0)
         WHERE tenant_id = ?`,
       [credits, refund.purchase.tenantId]
     )
   })
   ```

   The handler receives one call per provider refund (full or partial): `refund.amount` is this refund, `refund.purchase.refundedAmount` the cumulative total, and `refund.fullyRefunded` is true once the purchase amount is covered (or on any refund when the provider did not report the amount). `computeRefundClawback(granted, refund)` returns the units to take back for this refund; across partial refunds the units add up to the refunded share, and a full refund takes back everything. Same transaction and retry rules as fulfilment. Without a refund handler, refunds are still recorded but nothing is clawed back. Whether a balance may go negative (credits already spent) is your plugin's call.

The `notes` plugin is a working example: it sells `notes-credits-100`, credits it in `plugin_notes_credit_balances`, claws it back on refund (`plugins/notes/src/credits.ts`), and exposes `GET /credits` and `POST /credits/checkout`. The test seed maps the pack to a price on every provider and records one paid purchase for the `test-team` tenant.

## Authorization

### Registering an Authz Resolver

If your plugin needs custom authorization, export an `authzResolver`:

```typescript
import type { AuthzContext, AuthzCheck, AuthzDecision } from '@saas/shared'

export async function authzResolver(
  ctx: AuthzContext,
  check: AuthzCheck
): Promise<AuthzDecision> {
  const { ability } = check

  // Check ability and return decision
  if (ability === 'my-plugin.item.read') {
    return { allow: true }
  }

  return {
    allow: false,
    reason: `Unknown ability: ${ability}`,
  }
}
```

### Ability Naming Convention

Plugin abilities follow the pattern: `{namespace}.{resource}.{action}`

Examples:
- `notes.note.read`
- `notes.note.write`
- `notes.note.delete`

## UI Components (`@saas/ui`)

All plugins **must** use the `@saas/ui` workspace package for UI components. Do **not** import from `apps/web/components/ui/` or use a `@/*` path alias pointing into `apps/web`.

### Setup

Add the dependency and path aliases:

**`package.json`:**
```json
{
  "dependencies": {
    "@saas/ui": "workspace:*"
  }
}
```

**`tsconfig.json`:**
```json
{
  "compilerOptions": {
    "paths": {
      "@saas/ui": ["../../packages/ui/src/index.ts"],
      "@saas/ui/*": ["../../packages/ui/src/*"]
    }
  }
}
```

### Importing Components

```typescript
import { Button } from '@saas/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@saas/ui/card'
import { Input } from '@saas/ui/input'
import { cn } from '@saas/ui/utils'
```

### Available Components

`alert-dialog`, `alert`, `avatar`, `badge`, `button`, `card`, `dialog`, `dropdown-menu`, `form`, `input`, `label`, `scroll-area`, `select`, `separator`, `sheet`, `switch`, `table`, `tabs`, `textarea`, `utils`

### Plugin Auth

Use `usePluginAuth()` from `@saas/plugins-core/framework` instead of importing `useAuth` from the host app:

```typescript
import { usePluginAuth } from '@saas/plugins-core/framework'

function MyComponent() {
  const { user, isLoading, isAuthenticated } = usePluginAuth()
  // ...
}
```

## Client Entrypoint

Create `src/client.ts` for UI hooks:

```typescript
import type { NavItem, PluginTranslations } from '@saas/plugins-core'
import { translatePlugin } from '@saas/plugins-core'

const text = translatePlugin('my-plugin')

export const translations: PluginTranslations = {
  en: {
    nav_label: 'My Plugin',
  },
}

export function navItemsFilter(items: NavItem[]): NavItem[] {
  return [
    ...items,
    {
      id: 'my-plugin',
      label: text('nav_label', 'My Plugin'),
      labelKey: { namespace: 'my-plugin', key: 'nav_label' },
      href: '/my-plugin',
    },
  ]
}

export function register(context: { config?: unknown }): void {
  console.log('[my-plugin] Client registered')
}
```

`labelKey` lets the web app translate the label to the language of the user. `label` is the fallback. The filter needs the `ui:filter:nav` capability.

## Internationalization (Required)

All plugins must be i18n-ready by default.

- Every plugin **must own its translations** in its own package (do not rely on a central core plugin catalog).
- Every plugin **must ship a base English (`en`) catalog**.
- UI text in plugin code must use translation keys (no hardcoded user-facing strings in components/pages).
- `src/client.ts` must export a `translations` object so the plugin loader can register catalogs.
- Use plugin-scoped keys with `translatePlugin('<plugin-id>')` to avoid key collisions.

Optional language packs can be delivered as separate Tier A plugins that add or override locales for one or many plugins (for example, `@plugins/lang-fr`).

## Server Action Hooks

Action hooks let plugins react to core events (fire-and-forget, side effects only).

Handlers of core events run after the transaction of the request commits. They do not run when the request is rolled back. An error in a handler is logged and does not affect the request.

### Database access in a listener

Every listener, of an action or a filter, of the core or of another plugin, gets one more argument after those of the hook: its context, `{ tenantDb }`.

```typescript
import type { HookListenerContext, ServerPluginContext } from '@saas/plugins-core'

export function register({ hooks }: ServerPluginContext): void {
  hooks.registerAction('chatbot:conversation.escalated', async (payload, context) => {
    const { tenantDb } = context as HookListenerContext
    await createTicket(tenantDb as TenantDbClient, payload)
  })
}
```

**Use this client for every query, and never open a transaction of your own** (`db.transaction()`, `db.connection()`). The caller holds a database connection while it waits for you. If you take a second one, as many parallel requests as the pool has connections (10) wait for each other, and the API stops answering, for every tenant, for about a minute.

- The client is bound to the tenant of the event. You do not set `app.tenant_id` or `app.user_id`, and must not change them.
- **What you write is kept when you return, and undone when you throw.** Each listener has its own savepoint, so a failure touches neither the caller nor the other listeners. If you catch the error of a failed query, PostgreSQL refuses the next ones: you count as failed and your work is undone. To go on after an error, run the query in `tenantDb.transaction(async (trx) => { ... })`, a savepoint on the same connection.
- For a filter this includes a result that is refused: its writes are undone.
- Listeners of a hook run one after the other. Be quick, and do not wait for another service: the caller waits, and keeps its connection.

| Hook | `tenantDb` | Acting user |
|------|------------|-------------|
| Dispatched by a plugin route or job | Connection of the caller. Your work is committed or rolled back with it | The one of the caller; nobody on public routes and in jobs |
| Core event (table below) | One short transaction, shared by the listeners of the event. It commits after the last one | Nobody |
| Navigation filters | Connection of the request | The signed-in user |

`tenantDb` is `undefined`:

- without `app:db:read` or `app:db:write`. The two are not told apart;
- for an event without a tenant;
- for a [tenantless listener](#tenantless-listeners), which works for another tenant than the one of the event. It still opens its own transaction, so keep that for events of the core, which no request waits for;
- for a hook fired through the shared `hookRegistry` for another tenant than the one of the request. Dispatch with `core.forRequest(ctx).hooks` instead.

`app:resources.register` runs at boot and has no such argument.

### Features in a listener

A listener has no request context, but it sees the same feature switches as a route. Give `featurePolicy` the tenant of the event:

```typescript
export function register({ hooks, featurePolicy }: ServerPluginContext): void {
  hooks.registerFilter('notification:deliver', async (deliver, { tenantId }) => {
    if (!(await featurePolicy.has('preferences', { tenant: { id: tenantId } }))) return deliver
    // ...
  })
}
```

The core then reads the stored configuration of your plugin for this tenant (`features.preferences`), on the connection of the caller. A feature that the configuration does not mention has its `defaultEnabled` value. Each call is one query, so ask only when the answer matters. This needs no database capability.

### Which tenants a handler runs for

A hook dispatched for a tenant only reaches the plugins enabled for that tenant. The tenant is the `tenantId` of the payload, or the tenant of the request for hooks dispatched by a plugin. This applies to actions and to filters: a disabled plugin must neither act on the data of the tenant nor change what it sees, navigation items included. If the check itself fails, no plugin handler runs.

- Without a tenant (`app:*`, `auth:logged_out`, `auth:mfa_verified`, `auth:password_reset`, a `null` `tenantId`), every handler runs.
- `team:deleted` reaches every plugin, because the plugin states are deleted with the tenant.
- No plugin is enabled yet for a new tenant, so `team:created` and the `auth:registered` of its owner only reach [tenantless listeners](#tenantless-listeners).

### Tenantless listeners

A plugin that acts on another tenant than the one of the event, such as the tenant that referred a new customer, opts out of this check for one listener with `tenantless: true`:

```typescript
export function register({ hooks, pluginState }: ServerPluginContext): void {
  hooks.registerAction(
    'auth:registered',
    async (data) => {
      const referrerTenantId = await findReferrer(data)
      if (!referrerTenantId || !(await pluginState.isEnabledForTenant(referrerTenantId))) {
        return
      }
      await creditReferral(referrerTenantId)
    },
    { tenantless: true }
  )
}
```

```json
{ "hook": "auth:registered", "handler": "onRegistered", "tenantless": true }
```

The core does not check the tenant: the handler receives the events of every tenant, those that disabled the plugin included, and must check by itself that the plugin is enabled for the tenant it ends up acting on. `pluginState.isEnabledForTenant(tenantId)` answers for your own plugin only. It is part of the `register()` context, so keep a reference to it when the handler is declared in the manifest. It is also meant for `tenantless` routes. Always await it. For another tenant than the one of the request it uses one of two connections kept for this, so do not call it in a loop.

The option works for actions and filters, and only for the listener that declares it. For `team:deleted` you do not need it, and `isEnabledForTenant` is `false` by then.

### Subscribing to hooks

**Programmatic (in `register()`):**

```typescript
import type { ServerPluginContext } from '@saas/plugins-core'

export function register({ hooks }: ServerPluginContext): void {
  hooks.registerAction('auth:logged_in', async (data) => {
    // Track DAU/MAU
    await recordActiveUser(data.userId, data.tenantId)
  })

  hooks.registerAction('billing:subscription_created', async (data) => {
    // Track MRR
    await recordMrr(data.tenantId, data.amount, data.currency, data.interval)
  })
}
```

The third argument is a priority (`50` by default, lower runs first) or options: `{ priority, tenantless }`.

Register through the `hooks` argument: the shared `hookRegistry` skips the capability checks and the isolation described above.

**Declarative (in `plugin.meta.json`):**

```json
{
  "hooks": [
    { "hook": "auth:logged_in", "handler": "onLogin", "priority": 50 },
    { "hook": "billing:invoice_paid", "handler": "onInvoicePaid" }
  ]
}
```

### Available hooks

#### Lifecycle

| Hook | Payload | Notes |
|------|---------|-------|
| `app:boot` | `{ active: string[], quarantined: { pluginId, error }[] }` | Awaited. Fired after plugin boot completes. |
| `app:ready` | `{}` | Awaited. App is ready to accept requests. |
| `app:shutdown` | `{}` | Awaited. App is shutting down. |

#### Auth

| Hook | Payload | Notes |
|------|---------|-------|
| `auth:registered` | `{ userId, email, tenantId }` | New user registered. |
| `auth:logged_in` | `{ userId, method, tenantId }` | User logged in. `method`: `'password'` \| `'mfa'` \| `'google'` \| `'github'` \| `'sso'`. |
| `auth:logged_out` | `{ userId }` | User logged out. |
| `auth:mfa_verified` | `{ userId }` | MFA code verified. |
| `auth:password_reset` | `{ userId }` | Password reset completed. |

#### Teams / Tenancy

| Hook | Payload | Notes |
|------|---------|-------|
| `team:created` | `{ tenantId, ownerId, type }` | `type`: `'personal'` \| `'team'`. |
| `team:updated` | `{ tenantId, updatedFields }` | `updatedFields`: array of changed field names. |
| `team:deleted` | `{ tenantId, tenantName }` | Fired after deletion. |
| `team:member_added` | `{ tenantId, userId, role }` | Member added to team. |
| `team:member_removed` | `{ tenantId, userId, role }` | Member removed by admin. |
| `team:member_left` | `{ tenantId, userId, role }` | Member voluntarily left. |
| `team:switched` | `{ userId, tenantId, previousTenantId }` | User switched active tenant. |

#### Billing

| Hook | Payload | Notes |
|------|---------|-------|
| `billing:customer_created` | `{ tenantId, customerId }` | Stripe customer created for tenant. |
| `billing:subscription_created` | `{ tenantId, subscriptionId, tierId, providerSubscriptionId, amount, currency, interval }` | `amount` in cents, `interval`: `'month'` \| `'year'`. |
| `billing:subscription_updated` | `{ tenantId, subscriptionId, status, previousStatus, tierId, amount, currency, interval }` | Status or plan changed. `status` and `previousStatus`: `'active'` \| `'expired'` \| `'cancelled'`. |
| `billing:subscription_cancelled` | `{ tenantId, subscriptionId, tierId }` | Subscription cancelled. |
| `billing:invoice_paid` | `{ tenantId, subscriptionId, amountPaid, currency, invoiceId }` | Invoice payment succeeded. |
| `billing:payment_failed` | `{ tenantId, subscriptionId, invoiceId }` | Invoice payment failed. |
| `billing:purchase_completed` | `{ tenantId, purchaseId, pluginId, sku, amount, currency }` | One-off plugin purchase recorded. Observe only: fulfilment belongs in `billing.onPurchaseCompleted`. |
| `billing:purchase_refunded` | `{ tenantId, purchaseId, refundId, pluginId, sku, amount, refundedAmount, fullyRefunded, currency }` | One-off plugin purchase (partially) refunded. Observe only: clawback belongs in `billing.onPurchaseRefunded`. |

#### Compliance

| Hook | Payload | Notes |
|------|---------|-------|
| `audit:record` | `{ type, tenantId, actor, resource, meta }` | Mirrors every audit event. Observe only. |

#### Notifications (filter)

| Hook | Value | Argument | Notes |
|------|-------|----------|-------|
| `notification:deliver` | `boolean`, initially `true` | `{ tenantId, recipientId, type }` | Runs once per notification, right before it is created. Return `false` to suppress it. Needs `app:db:read`. |

```typescript
hooks.registerFilter('notification:deliver', async (deliver, { recipientId, type }, { tenantDb }) => {
  const db = tenantDb as TenantDbClient
  const { rows } = await db.rawQuery<{ enabled: boolean }>(
    `SELECT enabled FROM plugin_myplugin_preferences
      WHERE user_id = ? AND notification_type = ?`,
    [recipientId, type]
  )
  return deliver && (rows[0]?.enabled ?? true)
})
```

- Only the plugins enabled for the tenant of the notification are asked. Return `deliver` when you have no opinion: it holds the answer of the listeners that ran before yours.
- A listener that throws, or returns something else than a boolean, is logged and ignored: the notification is delivered unless another listener refuses it.
- Query through [`tenantDb`](#database-access-in-a-listener). The acting user is the sender's, if there is one, not the recipient.
- The sender waits for the answer: keep it to one query.
- Every notification passes through the filter, none is mandatory. The core creates none by itself, and sends security and billing messages by e-mail.

`notifications.send()` resolves to `{ status: 'delivered' }` or `{ status: 'suppressed' }`, and `sendBatch()` to one such result per notification, in the same order. A suppressed notification is not an error, and is not in the audit events. Await these calls before you run other queries.

### Example: Analytics plugin

```typescript
import type { ServerPluginContext } from '@saas/plugins-core'

export function register({ hooks }: ServerPluginContext): void {
  // DAU/MAU tracking
  hooks.registerAction('auth:logged_in', async ({ userId, tenantId }, { tenantDb }) => {
    await tenantDb.rawQuery('INSERT INTO plugin_analytics_active_users ...')
  })

  // MRR tracking
  hooks.registerAction('billing:subscription_created', async (data, { tenantDb }) => {
    const mrr = data.interval === 'year'
      ? (data.amount ?? 0) / 12
      : (data.amount ?? 0)
    await tenantDb.rawQuery('INSERT INTO plugin_analytics_mrr ...')
  })

  // Churn tracking
  hooks.registerAction('billing:subscription_cancelled', async ({ tenantId }, { tenantDb }) => {
    await tenantDb.rawQuery('UPDATE plugin_analytics_mrr SET churned_at = NOW() ...')
  })

  // LTV tracking
  hooks.registerAction('billing:invoice_paid', async ({ tenantId, amountPaid }, { tenantDb }) => {
    await tenantDb.rawQuery('UPDATE plugin_analytics_ltv SET total = total + ? ...')
  })
}
```

## Dispatching Your Own Hooks

A Tier C plugin granted `core:hooks:define` can define hooks for other plugins. Declare them in `definedHooks` (actions) or `definedFilters`, prefixed with your plugin ID, and dispatch them from a route handler:

```typescript
const { hooks } = core.forRequest(ctx)
const outcome = await hooks?.dispatchAction('chatbot:conversation.escalated', payload)

if (outcome && outcome.succeeded > 0) {
  // At least one plugin handled the escalation
}
```

`dispatchAction` resolves to `{ succeeded, failed }`, the number of handlers that ran and that threw. Both are `0` when no plugin enabled for the tenant listens and there is no [tenantless listener](#tenantless-listeners). It never rejects because of a handler, and does not tell which plugins ran or why one failed.

**Await the dispatch before you run other queries.** The listeners use your `tenantDb`, each in a savepoint: a query you run at the same time is undone with a listener that fails. The host waits for a dispatch you did not await before it commits, also inside a nested transaction opened with a callback. Pass the same number of arguments each time, because the context of a listener comes right after them.

If you dispatch or call a facade inside a nested transaction, open it with a callback, `ctx.tenantDb.transaction(async (trx) => { ... })`. With `const trx = await ctx.tenantDb.transaction()` the core cannot see it, and the two wait for each other forever.

A handler that catches its own error counts as succeeded, unless that error came from a query on its `tenantDb`. When you listen to a hook of another plugin, let the error propagate if the work was not done: it is logged, and the other handlers still run.

## Registering Your Plugin

Add your plugin to `packages/config/plugins.server.ts`:

```typescript
// 1. Add package name (required for sync migration resolution)
export const serverPluginPackages = {
  'my-plugin': '@my-org/my-plugin',  // Use your actual package name
}

// 2. Add manifest loader
export const serverPluginManifests = {
  'my-plugin': async () => {
    const mod = await import('@my-org/my-plugin/plugin.meta.json')
    return mod.default
  },
}

// 3. Add server entrypoint loader (Tier B only)
export const serverPluginLoaders = {
  'my-plugin': () => import('@my-org/my-plugin'),
}
```

> **Important:** The `serverPluginPackages` map must contain the authoritative package name
> from your `plugin.meta.json`. This is used for synchronous migration resolution.

## Running Migrations

After creating migrations, run:

```bash
cd apps/api
node ace migration:run
```

## Verifying Your Plugin

```bash
cd apps/api
node ace plugins:verify my-plugin
```

## Plugin Checklist

Before releasing a plugin, verify:

- [ ] `plugin.meta.json` has valid pluginId, packageName, version, tier
- [ ] All capabilities are declared in requestedCapabilities
- [ ] Tables are prefixed with `plugin_{pluginId}_`
- [ ] Every table is listed in the manifest `tables`
- [ ] Tenant tables have tenant_id NOT NULL
- [ ] Migrations call `app.apply_tenant_rls()` on tenant tables
- [ ] Migrations call `app.assert_tenant_scoped_table()` on tenant tables
- [ ] Platform tables (Tier C only) declare `"scope": "platform"`, and the plugin requests `core:db:platform`
- [ ] Migrations call `app.apply_platform_rls()` and `app.assert_platform_table()` on platform tables, with the plugin ID
- [ ] Platform tables are only queried through `platformDb`
- [ ] Final migration bumps schema version
- [ ] Server entrypoint exports `register` function
- [ ] If using authz, exports `authzResolver` function
- [ ] Plugin is added to loader maps in @saas/config
- [ ] UI components imported from `@saas/ui/*` (not `@/components/ui/*`)
- [ ] Plugin auth uses `usePluginAuth()` from `@saas/plugins-core/framework`
- [ ] Client entrypoint exports plugin `translations`
- [ ] Base `en` catalog exists in plugin package
- [ ] No hardcoded user-facing strings in plugin UI code
