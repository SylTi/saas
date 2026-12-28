# MCP Server and OAuth Sign-in

The `mcp` plugin (Tier C, `plugins/mcp`) lets AI assistants such as Claude or ChatGPT use the
app on behalf of a user. It serves an [MCP](https://modelcontextprotocol.io) endpoint and the
OAuth 2.1 authorization server that assistants sign in with. Your app supplies the tools.

The plugin does nothing until a plugin declares the tools, `APP_URL` is set and a workspace
enables it. Apps that do not use it see no change.

## How it works

1. The assistant reads `/.well-known/oauth-protected-resource` and
   `/.well-known/oauth-authorization-server`, registers itself or presents its client metadata
   document, and sends the user to the authorization endpoint.
2. The API sends the browser to the **connect page** of the web app, which checks the request.
   A signed-out user signs in first (email and password, or a configured OAuth provider). An
   invalid request is shown there, never redirected to the client by the API.
3. The user picks a workspace and the permissions, and allows. The assistant gets a code and
   exchanges it for an access token and a refresh token.
4. The assistant calls `POST /api/v1/apps/mcp/mcp` with the access token. Each tool calls one
   route of your API with that token, so the route applies its usual rules: role, tenant,
   validation.

The access token is an auth token of an `issuer: "oauth"` kind. The core checks it on each
route like any token with `routes`: route allowlist, scopes, tenant, plugin enabled.

The MCP endpoint only accepts tokens issued for it (the `resource` of RFC 8707). The same
token is also accepted on the REST routes its kind lists, since that is how the tools call
them, always within the scopes the user granted. Keep the kind's `routes` to what the tools
need.

## Declaring the tools

One plugin, usually the main app, declares the tools. The notes plugin does it as a demo
(`plugins/notes/plugin.meta.json` and `plugins/notes/src/mcp_tools.ts`).

### 1. The token kind

Declare an auth token kind with `"issuer": "oauth"` in `plugin.meta.json`. Its `routes` list the
MCP endpoint and every route a tool calls, each with the scope it needs:

```json
{
  "authTokens": {
    "kinds": [
      {
        "id": "assistant",
        "title": "AI assistants",
        "page": "/apps/mcp",
        "issuer": "oauth",
        "scopes": [
          {
            "id": "notes:read",
            "label": "Read your notes",
            "labelKey": { "namespace": "notes", "key": "scopes.read" },
            "defaultChecked": true
          },
          { "id": "notes:write", "label": "Create, edit and delete your notes" }
        ],
        "routes": [
          { "method": "POST", "pattern": "/api/v1/apps/mcp/mcp", "scope": null },
          { "method": "GET", "pattern": "/api/v1/apps/mcp/mcp", "scope": null },
          { "method": "DELETE", "pattern": "/api/v1/apps/mcp/mcp", "scope": null },
          { "method": "GET", "pattern": "/api/v1/apps/notes/notes", "scope": "notes:read" },
          { "method": "POST", "pattern": "/api/v1/apps/notes/notes", "scope": "notes:write" }
        ]
      }
    ]
  }
}
```

- Only the OAuth sign-in issues these tokens: `POST /api/v1/auth-tokens` refuses the kind, and
  Profile → Integrations does not list it. With `page: "/apps/mcp"` it links to the
  connected-assistants page instead.
- The scope labels and descriptions are shown on the connect page. A `required` scope is always
  granted.
- To show them in the user's language, add `labelKey` and `descriptionKey`: a key of the
  translation catalog of a plugin (`namespace` is its ID, usually your own), like the `labelKey`
  of a navigation item. The connect page shows the key in the user's locale, else in the app's
  default locale, else in `en`, else the plain `label` or `description`. Plain strings alone keep
  working: the keys are optional. Resolve them elsewhere with `translateDeclaredText()` from
  `@saas/plugins-core`.
- The texts of the plugin itself (connect page, connected-assistants page) ship in English and
  French (`plugins/mcp/src/translations.ts`). To reword them, for example to address users
  with "tu", override their keys with `pluginTranslations.mcp` in the main-app design
  ([plugin development](plugin-development.md#changing-the-wording-of-a-plugin-main-app-design)).
- Exactly one active plugin may declare a kind that lists `POST /api/v1/apps/mcp/mcp`.
- List `GET` and `DELETE` of the endpoint too: the endpoint answers `405` to them, as MCP
  clients expect, instead of the `403` of a route the kind does not list.

### 2. The tools

Answer the `mcp:tools` filter in `register()`. Append your tools and your server instructions,
and return the value:

```typescript
import type { McpToolDefinition, McpToolsFilterValue } from '@plugins/mcp/contract'

const tools: McpToolDefinition[] = [
  {
    name: 'list_notes',
    title: 'List notes',
    description: 'List the notes of the workspace, newest first.',
    route: 'GET /api/v1/apps/notes/notes',
    inputSchema: {
      type: 'object',
      properties: { page: { type: 'integer', minimum: 1 } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    request: ({ page }) => ({ query: typeof page === 'number' ? { page } : {} }),
  },
]

export async function register({ hooks }: ServerPluginContext): Promise<void> {
  hooks.registerFilter('mcp:tools', (value) => {
    const current = value as McpToolsFilterValue
    return {
      instructions: [...current.instructions, 'The notes tools read and write the notes.'],
      tools: [...current.tools, ...tools],
    }
  })
}
```

Import only types from `@plugins/mcp/contract` (a dev dependency): your plugin keeps working
without the MCP plugin.

| Field | Meaning |
|-------|---------|
| `name` | Unique, 1 to 64 letters, digits, `_` or `-` |
| `title`, `description` | Shown to the assistant. The description says when to use the tool |
| `route` | `"<METHOD> <pattern>"`, a route of the kind, exactly as it lists it |
| `inputSchema` | JSON Schema of the arguments, of type `object` |
| `annotations` | Optional MCP hints: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint` |
| `request(args, { tenantId })` | The REST request for the arguments: `params` for the `:name` parameters of the pattern, `query`, and a JSON `body` |

The arguments are not checked against `inputSchema`: the route validates what it receives, and
its `4xx` answers reach the assistant as tool errors. A `2xx` answer gives the `data` of the body,
or the whole body.

### Checks

When the API starts (`app:boot`), and at the first request otherwise, the plugin checks that:

- one active plugin declares the kind;
- every tool calls a route of the kind, other than the MCP endpoint;
- every route of the kind is called by a tool or is the MCP endpoint;
- every tool has a valid name, a description, an object `inputSchema` and a `request` function.

A failure is logged (`[mcp] The MCP server is unavailable: ...`), and the endpoint and the
OAuth server answer `503` until the next start.

### What a token sees

`tools/list` shows only the tools whose route scope the token holds (or whose scope is `null`).
A call to another tool is a tool error `403` `TokenScopeMissing`, and its route is not called.

## Setup

1. **`APP_URL`**: the public URL of the API, e.g. `https://app.example.com`. Its origin is the
   OAuth issuer, and `${APP_URL}/api/v1/apps/mcp/mcp` the resource that tokens are bound to.
   Without it, the metadata documents answer `404` and the OAuth endpoints `503`. Changing it
   invalidates the tokens already issued.
2. **`/.well-known`**: when the web app and the API share the public host, the web app forwards
   the two documents to the API (`apps/web/app/.well-known`). Behind a proxy of your own,
   route `/.well-known/oauth-*` to either.
3. **The connect page** is at `/oauth/authorize` on the web app, or at `oauthConnectPath` in the
   main-app design. Same rules as `publicPages`, but it requires a session.
4. **Give the assistants to workspaces**: include `mcp`, and the plugin that declares the tools,
   in a subscription tier (admin area, Tiers page, or `PUT /api/v1/admin/tiers/:id` with
   `{ "plugins": ["mcp", ...] }`). Every workspace on that plan or a higher one then has them,
   without enabling anything, and loses them below it. A plugin that no tier includes is
   enabled per workspace instead (`POST /api/v1/plugins/mcp/enable`). See "Plugins Included in
   Subscription Tiers" in [plugin-development.md](plugin-development.md).
5. **Schedule** `node ace plugins:run-jobs mcp mcp:cleanup` once a day: it revokes the grants
   unused for 90 days and deletes expired codes and refresh tokens.
6. **Migrations**: the plugin creates `plugin_mcp_clients` (platform table) and
   `plugin_mcp_grants`, `plugin_mcp_codes`, `plugin_mcp_refresh_tokens` (tenant tables).
7. **`TRUST_PROXY`**: behind a proxy that is not on the loopback, set it to the proxy's
   address, or every registration counts against the proxy's address and the limit of 10 per
   hour applies to all clients together.

## OAuth details

| | |
|-|-|
| Clients | Public only (`token_endpoint_auth_method: "none"`). Dynamic registration (RFC 7591), at most 10 per hour per IPv4 address or IPv6 /64; or a client metadata document: the `client_id` is an `https` URL whose JSON names the same `client_id` |
| Redirect URIs | `https`, `http` on `localhost`, `127.0.0.1` or `[::1]` (any port, RFC 8252), or the private-use scheme of a native app. Exact match otherwise |
| Authorization | Code with PKCE `S256` only. `resource`, when sent, must be the MCP endpoint (RFC 8707). The answer carries `iss` (RFC 9207) |
| Scopes | Those asked for, or all of the kind when none is known. The user may untick them |
| Access token | 1 hour, with the scopes the user granted |
| Refresh token | 30 days, rotated at each use. Using an old one revokes the grant |
| Code | 5 minutes, single use. A second use revokes the grant it created |
| Grant | A new one per authorization. Expires after 90 days without a refresh or a call |
| Revocation | RFC 7009 with the refresh or the access token: revokes the whole grant |

Client metadata documents are fetched through the outbound request guard of the core
(`app:http`): public addresses only, no redirects, 5 KB, 5 seconds. Outside production, `http`
on a loopback address is accepted too. They are cached in memory for 5 minutes.

The connected-assistants page (`/apps/mcp`) lists the grants of the signed-in user in the
current workspace and disconnects them. Grants are created and revoked with the audit events
`mcp.grant.created` and `mcp.grant.revoked` (with the reason).

Not included: CORS on the OAuth endpoints (assistants call them from their servers),
confidential clients, and sessions or streaming on the MCP endpoint (stateless, JSON answers).

The routes are listed in [API.md](./API.md#plugin-mcp-server).
