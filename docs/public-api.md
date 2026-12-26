# Public starter API

Send requests to the API host under `/api/v1`. The examples use
`http://localhost:3333`, the default local API origin. The public starter
includes the Notes plugin. Other plugin endpoints are available when the
corresponding plugin is installed and enabled for the workspace.

Use the [OpenAPI document](public-api.openapi.yaml) for the routes covered by this guide’s main workflows.

## Sign in and select a workspace

1. Send `POST /api/v1/auth/login` with `email` and `password` as JSON.
   Keep the session cookies for subsequent requests. If the response contains
   `data.requiresMfa: true`, repeat login with `mfaCode` before using the session.
   A session lasts 24 hours and ends earlier when the user changes their password
   or MFA settings, or calls `POST /api/v1/auth/logout-all`.
2. Use `GET /api/v1/auth/me` to read the signed-in user and current workspace.
   Use `GET /api/v1/tenants` to list the user's workspaces.
3. Call `POST /api/v1/tenants/{id}/switch` to update the user's selected
   workspace. Send `X-Tenant-ID` on billing and other tenant-scoped requests.
   The server checks membership and route permissions. The header alone grants
   no access.

This example lists notes in a workspace of an already authenticated session:

```bash
curl --fail-with-body --cookie ./session.cookies \
  -H 'Accept: application/json' \
  -H 'X-Tenant-ID: 42' \
  http://localhost:3333/api/v1/apps/notes/notes
```

Use a cookie jar produced by login with `curl --cookie-jar`, and substitute a
workspace ID that the user can access. Keep the cookie jar out of source control.

Integration tokens are issued for kinds and scopes declared by installed plugins.
Manage those tokens through the signed-in `/api/v1/auth-tokens` routes. A token
kind that declares `routes` lets its tokens call those routes with
`Authorization: Bearer <token>` instead of a session: see "API access with
tokens" in `docs/plugin-development.md`.

## Onboarding and billing

| Method and path | Access and behavior |
| --- | --- |
| `POST /api/v1/auth/register` | Public. Accepts `email`, `password`, and optional `fullName`. An optional `invitationToken` joins a matching pending invitation and selects its workspace. Ordinary registration returns a generic acknowledgement. |
| `GET /api/v1/auth/verify-email/{token}` | Session of the account being verified required. Redeems the token sent by email. A token of another account is refused like an invalid one. |
| `GET /api/v1/invitations/{token}` | Public. Describes a pending workspace invitation. Treat the URL as sensitive. |
| `POST /api/v1/invitations/{token}/accept` | Session required. The signed-in email must match the invitation. |
| `GET /api/v1/billing/tiers` | Public. Lists available plans and prices. |
| `GET /api/v1/billing/subscription?tenantId=42` | Session, workspace membership, and billing permission required. Returns the current subscription and billing-management eligibility. |
| `POST /api/v1/billing/portal` | Session and billing-management permission required. Send `tenantId` and an optional `returnUrl`. The response contains the provider portal URL in `data.url`. |

For both protected billing calls, send the same workspace ID in `X-Tenant-ID`
and in the query or JSON body. Use the provider's portal for receipts, payment
history and payment recovery. Available actions depend on the provider and its
account settings. Obtain a fresh portal URL each time.

## Notes

These routes require an enabled Notes plugin, a session, and workspace
membership with the appropriate Notes ability.

| Method and path | Behavior |
| --- | --- |
| `GET /api/v1/apps/notes/notes` | List workspace notes, newest first. Takes `page` and `limit` (50 by default, 100 at most) and returns page totals in `meta`. `content` holds the first 300 characters. |
| `POST /api/v1/apps/notes/notes` | Create a note with `title` (255 characters at most) and optional `content` (50,000 at most). |
| `GET /api/v1/apps/notes/notes/{id}` | Read a note. |
| `PUT /api/v1/apps/notes/notes/{id}` | Update a note's `title` or `content`. |
| `DELETE /api/v1/apps/notes/notes/{id}` | Delete a note. |

## Responses

JSON responses usually put records under `data` and may include a `message`.
Check the HTTP status first. Requests can return `401` when a session is missing
or invalid, `403` when membership or permissions are insufficient, `422` when
input validation fails, and `429` on rate-limited routes. Check any `error` and
`errors` fields for endpoint-specific details. A `500` response includes a
`requestId` to quote to the operator.

See the [endpoint reference](API.md) for plugin and deployment-specific APIs.
