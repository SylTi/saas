# API Documentation

Start with the [Public starter API](public-api.md) for sessions, workspace selection, and examples.

This document provides an overview of all REST API endpoints available in the application.

Base URL: `/api/v1`

One endpoint is outside the base URL. It needs no authentication and answers `{ "data": { "status": "ok", "version": "v1" } }`:

```
GET /
```

## Authentication

Most endpoints require authentication via session cookies. Protected endpoints return `401 Unauthorized` if not authenticated.

A protected endpoint also accepts an `expectedUserId` query parameter: the id of the account the client shows. When the session belongs to another user (for example after signing in as someone else in another tab), it returns `403` `AccountChanged` and does nothing. The web app sends it on every request except `GET /auth/me`, with the `X-Tenant-ID` of the workspace it shows.

A session ends after 2 hours without a request, and at the latest 24 hours after sign-in. Resetting or changing the password, enabling or disabling MFA, and `POST /auth/logout-all` end the other sessions of the user.

### Register

Creates the account and its personal workspace, and emails a verification link.

```
POST /api/v1/auth/register
```

**Authentication:** Not required

**Request Body:** `email`, `password` (8 to 128 characters), and optionally `fullName` (2 to 255 characters) and `invitationToken`.

**Response (201):** the same whether or not the address already has an account:
```json
{ "message": "Registration initiated. Please check your email to verify your account." }
```

With a valid `invitationToken`, the account also joins the tenant of the invitation, which becomes its current tenant:
```json
{
  "data": {
    "id": 1,
    "email": "user@example.com",
    "fullName": "John Doe",
    "role": "user",
    "currentTenantId": 2,
    "personalTenantId": 3,
    "joinedTenant": { "id": 2, "name": "Acme Corp", "slug": "acme-corp", "role": "member" },
    "emailVerified": false
  },
  "message": "..."
}
```

**Errors:** only with an `invitationToken`, and no account is created: `400` `InvalidInvitation` (unknown, used or expired), `400` `EmailMismatch` (sent to another address), `400` `LimitReached` (the tenant has no room for another member)

### Log In

```
POST /api/v1/auth/login
```

**Request Body:** `{ "email": "...", "password": "...", "mfaCode"?: "123456" }`. `mfaCode` is an authenticator or backup code (6 to 11 characters).

**Response:** the user, in the same shape as [Get Current User](#get-current-user), with `"message": "Login successful"`.

When the account uses MFA and `mfaCode` is missing, the response is `200` with `{ "data": { "requiresMfa": true } }` and no session: send the request again with `mfaCode`. An authenticator code is accepted once.

**Errors:** `401` `InvalidCredentials`, `401` `InvalidMfaCode`. An installed sign-in policy can refuse the method with `403`; when that policy cannot be checked, the response is `503`.

### Complete an OAuth Sign-In with MFA

After an OAuth sign-in to an account that uses MFA, the callback redirects to `/login?mfaRequired=true` and the session holds the pending sign-in. Send the code to finish it.

```
POST /api/v1/auth/mfa/challenge
```

**Request Body:** `{ "code": "123456" }` (authenticator or backup code)

**Response:** same as a successful login.

**Errors:** `401` `MfaChallengeExpired` (start the sign-in again), `401` `InvalidMfaCode`

### Get MFA Status

```
GET /api/v1/auth/mfa/status
```

**Authentication:** Required

**Response:** `{ "data": { "mfaEnabled": true, "backupCodesRemaining": 10 } }`

### Set Up MFA

Creates the secret and the backup codes. MFA stays off until [Enable MFA](#enable-mfa) confirms them, within 10 minutes.

```
POST /api/v1/auth/mfa/setup
```

**Authentication:** Required

**Response:**
```json
{
  "data": {
    "secret": "...",
    "qrCode": "data:image/png;base64,...",
    "backupCodes": ["..."]
  },
  "message": "..."
}
```

**Errors:** `400` `MfaAlreadyEnabled`, `403` `RecentSignInRequired` (the account has no password and [the sign-in is not recent](#recent-sign-in))

### Enable MFA

```
POST /api/v1/auth/mfa/enable
```

**Authentication:** Required

**Request Body:** `{ "code": "123456", "currentPassword": "..." }`. `code` is the 6-digit authenticator code. `currentPassword` is required when the account has a password. The secret stays on the server between `POST /auth/mfa/setup` and this call.

**Response:** `{ "data": { "mfaEnabled": true } }` with a `message`.

**Errors:** `400` `InvalidPassword` (missing or wrong), `400` `MfaSetupExpired` (call setup again), `400` `MfaAlreadyEnabled`, `400` `InvalidCode`

### Disable MFA

Ends the other sessions of the user.

```
POST /api/v1/auth/mfa/disable
```

**Authentication:** Required

**Request Body:** `{ "code": "123456" }` (authenticator or backup code)

**Response:** `{ "data": { "mfaEnabled": false } }` with a `message`.

**Errors:** `400` `MfaNotEnabled`, `400` `InvalidCode`

### Regenerate Backup Codes

Replaces every backup code of the user.

```
POST /api/v1/auth/mfa/regenerate-backup-codes
```

**Authentication:** Required

**Request Body:** `{ "code": "123456" }` (authenticator or backup code)

**Response:** `{ "data": { "backupCodes": ["..."] } }` with a `message`.

**Errors:** `400` `MfaNotEnabled`, `400` `InvalidCode`

### Get Current User

```
GET /api/v1/auth/me
```

**Authentication:** Required

**Response:**
```json
{
  "data": {
    "id": 1,
    "email": "user@example.com",
    "fullName": "John Doe",
    "role": "user",
    "currentTenantId": 2,
    "currentTenant": {
      "id": 2,
      "name": "Acme Corp",
      "slug": "acme-corp",
      "type": "team",
      "balance": 0,
      "balanceCurrency": "usd"
    },
    "effectiveSubscriptionTier": {
      "id": 1,
      "slug": "free",
      "name": "Free",
      "description": null,
      "level": 0,
      "maxTeamMembers": 1,
      "priceMonthly": null,
      "yearlyDiscountPercent": null,
      "features": {},
      "isActive": true
    },
    "emailVerified": true,
    "hasPlaceholderEmail": false,
    "mfaEnabled": false,
    "avatarUrl": null,
    "createdAt": "2024-01-01T00:00:00.000Z",
    "updatedAt": "2024-01-01T00:00:00.000Z"
  }
}
```

`currentTenant` is `null` when the user has no current tenant. `hasPlaceholderEmail` is `true` when the sign-in provider gave no verified email, so that no email reaches the account.

### Update Profile

```
PUT /api/v1/auth/profile
```

**Authentication:** Required

**Request Body:** `fullName` and `avatarUrl`, both optional. `fullName` has 2 to 255 characters; `null` or an empty value removes the name. `avatarUrl` is an `http` or `https` URL, or `null`.

**Response:** `data` with `id`, `email`, `fullName`, `role`, `emailVerified`, `mfaEnabled` and `avatarUrl`, and a `message`.

### Change Password

Ends the other sessions of the user.

```
PUT /api/v1/auth/password
```

**Authentication:** Required

**Request Body:** `currentPassword`, `newPassword` (8 to 128 characters) and `newPasswordConfirmation` (same value), all required. `mfaCode` (authenticator or backup code) is only read in the case described below.

This route cannot set the first password of an account created through a provider. For such an account it changes nothing, emails a link for [the password reset](#reset-password) and returns `409`.

When the provider gave no verified email, the account has a placeholder address that no email reaches. Only then does this route set the first password: the value of `currentPassword` is ignored, and `mfaCode` is required when two-factor authentication is enabled. Without two-factor authentication, [the sign-in must be recent](#recent-sign-in).

**Response:** `200` with a `message`.

**Errors:**
- `400` `InvalidPassword` - The current password is wrong
- `400` `InvalidCode` - Setting the first password needs `mfaCode`, which is missing or wrong
- `403` `RecentSignInRequired` - Setting the first password needs a recent sign-in
- `409` `PasswordNotSet` - The account has no password yet; a link to set one has been emailed
- `503` `MailNotSent` - The account has no password yet, and the link to set one could not be emailed; try again later. A link sent before stays valid

### Request a Password Reset

Emails a reset link that is valid for 1 hour.

```
POST /api/v1/auth/forgot-password
```

**Authentication:** Not required

**Request Body:** `{ "email": "..." }`

**Response:** `200` with the same `message` whether or not the account exists. The answer is also the same when the account reached its [limit](#rate-limits): no email is sent then, and the last link stays valid.

### Reset Password

Ends every session of the user.

```
POST /api/v1/auth/reset-password
```

**Authentication:** Not required

**Request Body:** `token` (from the email), `password` (8 to 128 characters) and `passwordConfirmation` (same value).

**Response:** `200` with a `message`.

**Errors:** `400` `InvalidToken`

### Verify Email

```
GET /api/v1/auth/verify-email/:token
```

**Authentication:** Required, with a session of the account that the token was sent for. The token proves control of the mailbox, the session proves who holds the account.

**Errors:** `401` when signed out, `400` `InvalidToken` when the token is unknown, expired, already used or belongs to another account. A refused token stays usable by its account until it expires.

The owner of an address who did not create the account uses `POST /auth/forgot-password`: resetting the password of a never-verified account removes everything its creator set up.

### Resend Verification Email

Emails a link that is valid for 24 hours.

```
POST /api/v1/auth/resend-verification
```

**Authentication:** Required

**Response:** `200` with a `message`.

**Errors:** `400` `AlreadyVerified`, `400` `NoEmailAddress` (the account only has a placeholder address), `429` after 3 requests in an hour, `503` `MailNotSent` (the email could not be sent; try again later, a link sent before stays valid)

### Get Login History

The last 10 sign-in attempts of the user, newest first.

```
GET /api/v1/auth/login-history
```

**Authentication:** Required

**Response:**
```json
{
  "data": [
    {
      "id": 1,
      "loginMethod": "password",
      "success": true,
      "ipAddress": "203.0.113.10",
      "userAgent": "Mozilla/5.0 ...",
      "failureReason": null,
      "createdAt": "2025-01-01T00:00:00.000Z"
    }
  ]
}
```

### Log Out

Ends the current session.

```
POST /api/v1/auth/logout
```

**Authentication:** Required

**Response:** `{ "message": "Logout successful" }`

### Log Out Everywhere

Ends every session of the user, including the current one.

```
POST /api/v1/auth/logout-all
```

**Authentication:** Required

### List Enabled OAuth Providers

The providers the API can sign in with: those whose client id and client secret are both set (`GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET`). The web app reads it on the server to choose the buttons of the login, register and settings pages; the main-app design can narrow it further with `oauthProviders`.

```
GET /api/v1/auth/oauth/providers
```

**Authentication:** Not required

**Response:**
```json
{
  "data": ["google"]
}
```

`data` is empty when no provider is configured.

### Start an OAuth Sign-In

Redirects the browser to the provider, `google` or `github`.

```
GET /api/v1/auth/oauth/:provider/redirect
```

**Authentication:** Not required

**Query Parameters:**
- `callbackUrl` (optional): path to open after the sign-in. It starts with a single `/`, contains no backslash or control character and has at most 512 characters; any other value is ignored.

**Errors:** `400` `InvalidProvider`, `404` `ProviderNotEnabled` (the provider is [not configured](#list-enabled-oauth-providers))

### OAuth Callback

The provider sends the browser back here, for a sign-in as well as for [linking an account](#link-an-oauth-account).

```
GET /api/v1/auth/oauth/:provider/callback
```

**Authentication:** Not required

**Response:** a redirect to the frontend:
- Signed in: `/auth/callback?success=true&isNewUser=...`, with `callbackUrl` when one was given
- Account with MFA: `/login?mfaRequired=true`, with `callbackUrl` when one was given; [the code](#complete-an-oauth-sign-in-with-mfa) is expected within 5 minutes
- Account linked: `/profile/settings?success=true&provider=...`
- Link refused: `/auth/callback?error=<message>`

### OAuth Callback Errors

`GET /auth/oauth/:provider/callback` answers with a redirect, except for a `503` when an installed sign-in policy cannot be checked. A failed sign-in goes to `/login?error=<code>` on the frontend: `invalid_provider` (also for a provider that is [not enabled](#list-enabled-oauth-providers)), `session_expired`, `access_denied`, `sign_in_denied` or `authentication_failed`. When the sign-in was started with a `callbackUrl`, it is added to that address, so that the next attempt returns to the same page. After `sign_in_denied` nothing is kept: no new account, no provider link and no session. A link started by a user who is no longer signed in also ends with `session_expired`. A link that was not finished within 10 minutes is refused with `/auth/callback?error=<message>`, and never signs anyone in.

### List Linked OAuth Accounts

```
GET /api/v1/auth/oauth/accounts
```

**Authentication:** Required

**Response:**
```json
{
  "data": [
    {
      "provider": "github",
      "email": "user@example.com",
      "name": "John Doe",
      "avatarUrl": null,
      "linkedAt": "2024-01-01T00:00:00.000Z"
    }
  ]
}
```

### Link an OAuth Account

Redirects the browser to the provider to link an account to the signed-in user.

```
GET /api/v1/auth/oauth/:provider/link
```

**Authentication:** Required

**Errors:** `400` `InvalidProvider`, `404` `ProviderNotEnabled`, `400` `AlreadyLinked`. When [the sign-in is not recent](#recent-sign-in), the browser is redirected to `/auth/callback?error=recent_sign_in_required` on the frontend instead of the provider.

### OAuth Link Callback

Completes a link when the provider returns to this address instead of the OAuth callback.

```
GET /api/v1/auth/oauth/:provider/link/callback
```

**Authentication:** Required

**Response:** a redirect to `/profile/settings?success=true&provider=...` on the frontend, or to `/auth/callback?error=<message>`. Nothing is linked unless the signed-in user is the one who [started the link](#link-an-oauth-account) in this browser, less than 10 minutes ago; each start can be completed once.

### Unlink an OAuth Account

```
DELETE /api/v1/auth/oauth/:provider/unlink
```

**Authentication:** Required

**Response:** `200` with a `message`, also when no account of this provider was linked. A provider that is no longer [enabled](#list-enabled-oauth-providers) can still be unlinked.

**Errors:** `400` `InvalidProvider`, `400` `CannotUnlink` (the account has no password and no other linked provider that is still enabled)

### Recent Sign-In

A session alone cannot add a way to sign in to an account. These actions need a session opened less than 10 minutes ago, with any sign-in method:

- [linking a provider](#link-an-oauth-account);
- [setting up MFA](#set-up-mfa) on an account without a password;
- [setting the first password](#change-password) of an account with a placeholder address and no MFA.

Otherwise the API answers `403` `RecentSignInRequired`, or redirects when the route is opened by the browser. Sign out, sign in again and repeat the action. A request that checked a password or an MFA code and opened a new session (changing the password, enabling or disabling MFA) counts as a sign-in.

[Auth tokens](#auth-tokens) are not covered: a session is enough to create one, and it keeps working after a password change or a sign-out from every device. After a stolen session, [revoke](#revoke-auth-token) the unknown ones too.

### Sessions and CSRF

`POST`, `PUT`, `PATCH` and `DELETE` requests need the CSRF token of the session, sent back from the `XSRF-TOKEN` cookie in the `X-XSRF-TOKEN` header. Any `GET` request gives a client without a session both cookies.

A `POST`, `PUT`, `PATCH` or `DELETE` request that arrives without a session cookie gets no session cookie in the response, unless it signs the user in. A form posted from another site therefore cannot replace the session of a visitor.

## Response Format

Responses follow this format:

```json
// Success
{ "data": T | T[], "message"?: "Optional" }

// Error
{
  "error": "ErrorType",
  "message": "Human readable",
  "errors"?: [{ "field": "email", "message": "...", "rule": "..." }]
}
```

Errors raised before an endpoint runs its own checks have a shorter body:

| Status | Cause | Body |
|--------|-------|------|
| `401` | Not signed in | `{ "errors": [{ "message": "..." }] }` |
| `404` | Unknown record, on endpoints that list no `404` error name | `{ "message": "Row not found" }` |
| `422` | Invalid request fields | `{ "errors": [{ "field": "email", "message": "...", "rule": "..." }] }` |
| `429` | Rate limit | `{ "errors": [{ "message": "...", "retryAfter": 60 }] }` |

A write request with a missing or wrong CSRF token is redirected back instead of getting a JSON error.

Endpoints that require a tenant read its id from the `X-Tenant-ID` header. Without the header they fall back to a `tenant_id` cookie, which only counts when the API signed it: a plain cookie set by a browser script is ignored, so clients must send the header. These endpoints return `400` `TenantRequired` without a valid one (a positive integer up to 2147483647) and `403` `Forbidden` when the user is not a member.

Admin endpoints return `403` `Forbidden` to users who are not platform admins. Ids in admin routes are numeric; any other value returns `404` `NotFound`, before the sign-in check.

`priceMonthly`, `creditAmount`, `discountValue` and `minAmount` are stored as decimals: read back, they are strings such as `"1999.00"`. Requests send them as numbers.

Unexpected server errors never describe their cause in production. The body carries an id that also appears in the server logs:

```json
{
  "error": "InternalServerError",
  "message": "An unexpected error occurred",
  "requestId": "..."
}
```

A request that fails with an unhandled error leaves no partial change in the database.

## Rate Limits

A request over the limit gets `429`. "Address" is the client IP address (an IPv6 client counts as its /64 network).

| Endpoints | Limit |
|-----------|-------|
| `POST /auth/login` | 5 per 15 minutes per address, and 20 per 15 minutes per account |
| `POST /auth/mfa/challenge` | 5 per 15 minutes per address (shared with login), and 20 per 15 minutes per account |
| `POST /auth/register` | 3 per hour per address |
| `POST /auth/forgot-password` | 3 per hour per address. This route sends an account at most 5 emails per hour; further requests get the usual answer, not `429` |
| `PUT /auth/password`, when it emails a link to set the first password | 3 per hour per user, on top of the limit below |
| `POST /auth/reset-password` | 10 per hour per address |
| `POST /auth/resend-verification` | 3 per hour per user |
| `PUT /auth/password`, `POST /auth/mfa/enable`, `POST /auth/mfa/disable`, `POST /auth/mfa/regenerate-backup-codes` | 5 per 15 minutes per user, shared |
| Redeem coupon, validate discount code, checkout with a discount code | 10 per 15 minutes per user, shared |
| Plugin routes (`/apps/*`) | 300 per minute per user; public routes 20 per minute per address |
| Admin endpoints | 100 per minute per user |
| Other API endpoints | 100 per minute per user, or 20 per minute per address when signed out |
| Payment provider webhooks and `GET /` | No limit |

---

## Collab Plugin

Base prefix: `/api/v1/apps/collab`

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/comments` | Create comment |
| GET | `/comments` | List comments for a resource, oldest first (`?resource_type=&resource_id=&limit=&afterId=`) |
| DELETE | `/comments/:id` | Delete comment |
| POST | `/shares` | Create or update a share |
| GET | `/shares` | List shares for a resource (`?resource_type=&resource_id=&limit=`) |
| DELETE | `/shares/:id` | Revoke share |
| GET | `/mentions` | List the current user's unresolved mentions |
| POST | `/mentions/:id/read` | Mark mention as read, which resolves it |

Request bodies:
- `POST /comments`: `{ "resource_type", "resource_id", "body", "parent_id"? }`. `@<userId>` in `body` mentions a user. `body` has at most 10,000 characters.
- `POST /shares`: `{ "resource_type", "resource_id", "shared_with_user_id", "permission"? }`. `permission` is `read` (default), `comment` or `manage`.

`limit` goes from 1 to 200 (default 50). To read the next page of comments, send the `id` of the last one as `afterId`. A page with fewer than `limit` comments is the last.

Creating returns `201`, deleting returns `200` with `{ "data": { "id": 1, "deleted": true } }`.

Feature gates:
- Disabled route features return `403` with `E_FEATURE_DISABLED`.
- `comments` gates the `/comments` routes, `shares` the `/shares` routes and `mentions` the `/mentions` routes.
- Threaded comments (`parent_id`) require `threads`.
- Mention side effects require `mentions`.

Roles, unless the plugin config sets other rights in `rbac.roles`:
- Comments: owners, admins and members create them. The author can delete a comment, owners and admins can delete any. Every role can list them.
- Shares: only owners and admins list, create, change and revoke them.
- Viewers and custom roles only read comments.
- A refusal is `403` `Forbidden`.

`rbac.roles.<role>` accepts `comment_create`, `comment_delete`, `share_create` and `share_manage`:
- `share_create` lets a role list the shares of a resource, create shares and change its own.
- `share_manage` includes `share_create` and extends it to the shares created by others.
- `share_manage: false` without `share_create` refuses both: the role neither lists nor creates shares. Add `share_create: true` to let the role manage its own shares only.
- The creator of a share can always revoke it. The owner always has every right.

Errors:
- `400` `ValidationError`
- `404` `ResourceNotFound` (creating or listing the comments or shares of a resource that does not exist), `CommentNotFound`, `ShareNotFound`, `MentionNotFound`, `UserNotFound`
- `503` `ServiceUnavailable` or `CoreFacadeUnavailable`: a core service the plugin needs is not available to it

Mentions:
- Only members of the tenant are recorded. Mentioning oneself does nothing.
- A mentioned member gets a `collab.mention.created` notification that links to `/apps/collab/resources/<resource_type>/<resource_id>`, where the comments of the resource are shown.
- For a comment made with `POST /comments`, the notification is sent at once.
- For a comment made on a wiki page with the wiki plugin's route, the job `collab:notify-mentions` sends it, 100 mentions per tenant and run. Schedule it every minute (see "Tâches planifiées des plugins" in the README): without it these mentions are recorded but never notified. The job drops mentions that are already read, older than a day or in a deleted comment, and those of a tenant whose `mentions` feature is off.

Comments from the wiki plugin follow the rules of `POST /comments`: the `comments` and `mentions` features, the rights of the author and the length limit. The plugin listens to the filter `wiki:page.comment.allowed` and the hook `wiki:page.comment.requested` (see [Wiki Plugin](#wiki-plugin)).

Hooks:
- `collab:comment.created`, `collab:comment.deleted`
- `collab:mention.created`
- `collab:share.created`

Database:
- `plugin_collab_comments`, `plugin_collab_shares`, `plugin_collab_mentions` (tenant-scoped, RLS)
- Schema version 2 adds `plugin_collab_mentions.notification_pending`. Run the migrations before starting the API with this version of the plugin.

---

## Files Plugin

Base prefix: `/api/v1/apps/files`

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/admin/config/validate` | Check tenant settings and test the connection to the storage (requires `files.policy.manage`) |
| GET | `/admin/rbac` | Read tenant RBAC policy for files plugin |
| PUT | `/admin/rbac` | Update tenant RBAC policy for files plugin |
| POST | `/upload` | Upload file object |
| GET | `/objects` | List file metadata (`?resource_type=&resource_id=&limit=`, `limit` 1-200, default 50) |
| GET | `/objects/:id` | Get one file metadata record |
| GET | `/objects/:id/content` | Download file bytes |
| DELETE | `/objects/:id` | Soft-delete file |

Feature gates:
- Disabled route features return `403` with `E_FEATURE_DISABLED`.
- `admin_config` gates `/admin/config/validate`.
- `admin_config` gates `/admin/rbac` (GET/PUT).
- `uploads` gates `/upload`.
- `downloads` gates all GET object routes.
- `deletes` gates `DELETE /objects/:id`.

Storage:
- The operator chooses where files are stored, with the `FILES_STORAGE_*` environment variables of the API (see `apps/api/.env.example`). Drivers: `local`, `aws_s3`, `cloudflare_r2`, `backblaze_b2`, `gcs`, `azure_blob`.
- Without a valid configuration the API starts and logs it once. Uploads, downloads and deletes then return `503` `FilesConfigInvalid`. Listing files and reading their metadata still work.
- Tenants cannot choose the storage: `storageMode`, `local` and `cloud` in the plugin config have no effect.
- A call to a remote storage is given up after 30 seconds. Uploads, downloads and the connection test then return `503` `StorageUnavailable`.
- Deleting a tenant deletes every object under `<prefix>/<tenant id>/` in the configured storage, whether or not the tenant has enabled the plugin. Each deployment therefore needs its own bucket, container or prefix (its own root folder with `local`).
- An object of a remote storage that cannot be deleted does not stop the deletion of the others. The failure is logged and not retried. The storage credentials need the right to list objects.

Tenant settings, in the plugin config:
- `maxFileSizeMb`: positive integer, at most the operator's `FILES_MAX_FILE_SIZE_MB` (20 by default).
- `allowedMimeTypes`: array of accepted MIME types.
- `rbac`: see below.

#### POST `/admin/config/validate` body:

```json
{
  "config": {
    "maxFileSizeMb": 10,
    "allowedMimeTypes": ["image/png", "application/pdf"]
  }
}
```

- `200`: `{ "data": { "valid": true, "provider": "local" }, "message": "..." }`. The settings are not saved.
- `400` `ValidationError`: invalid settings, or a size above the operator's maximum.
- `503` `FilesConfigInvalid`: the operator has not configured the storage. `503` `StorageUnavailable`: the connection test failed.

#### POST `/upload`

`multipart/form-data` with the file in `file`, and optionally `resource_type`, `resource_id` and `metadata` (object). Returns `201`.

- `400`: missing file, file too large, MIME type not allowed, or `resource_type` without a valid `resource_id`.
- `400` also when the file name has more than 255 characters, contains `/`, `\` or control characters, or is `.` or `..`.
- `404` `ResourceNotFound`: the resource does not exist.
- `503` `FilesConfigInvalid` (storage not configured, or invalid tenant settings), `StorageUnavailable` (the storage failed) or `ServiceUnavailable` (a core service the plugin needs is not available to it).

The API first writes the files of the request to the system's temporary folder. The route removes them when it ends, whether the upload succeeded or not. If the metadata cannot be saved, the stored object is deleted again.

#### GET `/objects/:id/content`

- PNG, JPEG, GIF, WebP, AVIF and plain text are served with their type, to display in the browser.
- Every other type, HTML, SVG and PDF included, is an `application/octet-stream` attachment. `mimeType` in the metadata keeps the declared type.
- Every answer has `X-Content-Type-Options: nosniff`.

An unknown file returns `404` `FileNotFound`. `DELETE /objects/:id` returns `200` with `{ "data": { "id": 1, "deleted": true } }`, even if the storage could not remove the bytes: that failure is logged.

Authorization:
- RBAC policy: `config.rbac.roles.{owner|admin|member|viewer}.{upload|read|delete|manage}`.
  - Without a saved policy, viewers can only read. Custom roles have the rights of `member`.
  - A saved policy without a `viewer` entry gives viewers the rights of `member`.
  - `PUT /admin/rbac` with a `member` right set to `false` and no `viewer` entry also removes that right from viewers.
  - The owner always keeps `manage`.
  - `PUT /admin/rbac` body: `{ "rbac": { "roles": { "member": { "delete": false } } } }`. An invalid policy returns `400` `ValidationError`.
  - A refusal is `403` `Forbidden`.
- Abilities enforced through core authz namespace `files.`:
  - `files.file.upload`
  - `files.file.read`
  - `files.file.delete`
  - `files.policy.manage`

Hooks:
- `files:file.uploaded`
- `files:file.deleted`

---

## Webhooks Plugin

Base prefix: `/api/v1/apps/webhooks`

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/admin/endpoints` | List tenant webhook endpoints |
| POST | `/admin/endpoints` | Create webhook endpoint |
| PUT | `/admin/endpoints/:id` | Update webhook endpoint |
| DELETE | `/admin/endpoints/:id` | Soft-delete webhook endpoint |
| GET | `/admin/subscriptions` | List endpoint subscriptions |
| POST | `/admin/subscriptions` | Create webhook subscription |
| PUT | `/admin/subscriptions/:id` | Update webhook subscription |
| POST | `/admin/events` | Queue webhook event for matching subscriptions |
| GET | `/admin/deliveries` | List webhook deliveries (`?status=&limit=`, `limit` default 10, max 50) |
| GET | `/admin/deliveries/:id` | Get one webhook delivery |
| POST | `/admin/deliveries/:id/replay` | Queue a new delivery of the same event |
| POST | `/admin/deliveries/dispatch` | Make waiting retries due now (`{ "limit"? }`, default 10, max 50). Sends nothing |

Only owners and admins can use these routes. Other roles, custom ones included, get `403` `Forbidden`.

Request bodies:
- `POST /admin/endpoints`: `{ "name", "url", "secret", "enabled"?, "timeoutMs"? }`. `name` has at most 120 characters and `url` 2048. `timeoutMs` goes from 1 to 60000 (default 10000), but a delivery never waits more than 15 seconds. Every field is optional in `PUT`. The secret is never returned: `hasSecret` tells whether there is one.
- `POST /admin/subscriptions`: `{ "endpointId", "hookName", "enabled"? }`. `hookName` looks like `namespace:event.name`. Subscribing an endpoint again to the same hook updates the subscription.
- `POST /admin/events`: `{ "hookName", "payload"? }`. Returns `201` with `{ "data": { "event": { ... }, "queuedDeliveryCount": 2 } }`.

`status` is `pending`, `processing`, `failed`, `succeeded` or `dead_letter`.

Errors:
- `400` `ValidationError`: also for a URL that is refused, with the reason in `message`
- `404` `EndpointNotFound`, `SubscriptionNotFound`, `DeliveryNotFound`. Replaying a delivery whose endpoint was deleted returns `EndpointNotFound`
- `409` `EndpointDisabled`: replaying a delivery whose endpoint is disabled. Enable it first
- `503` `UrlCheckBusy`, with `Retry-After: 5`: creating an endpoint or changing its URL while the tenant already has a URL check running, or two other tenants have one, in the same API process. Send the request again
- `503` `CoreFacadeUnavailable`: a core service the plugin needs is not available to it

Feature gates:
- Disabled route features return `403` with `E_FEATURE_DISABLED`.
- `endpoint_management` gates endpoint CRUD routes.
- `subscriptions` gates subscription routes and event enqueue route.
- `deliveries_read` gates delivery read routes.
- `replay` gates replay and dispatch routes. The job sends deliveries even when it is off.

Abilities enforced through core authz namespace `webhooks.`:
- `webhooks.endpoint.manage`
- `webhooks.subscription.manage`
- `webhooks.delivery.read`
- `webhooks.delivery.replay`

Endpoint URLs:
- The URL must use `https`. `http://localhost`, `http://127.0.0.1` and `http://[::1]` are accepted outside production only.
- Refused: URLs with credentials, host names that do not resolve, addresses that are not public (loopback, private, link-local, reserved, cloud metadata), and the ports 21, 22, 23, 25, 465, 587, 6379 and 11211.
- The URL is checked when it is saved and again at each delivery.

Deliveries:
- `POST /admin/events` queues an event. The plugin does not listen to the hooks of other plugins.
- Only the job `webhooks:dispatch-deliveries` sends deliveries. Schedule it every minute (see "Tâches planifiées des plugins" in the README): without it nothing is sent.
- `POST /admin/deliveries/dispatch` makes up to `limit` deliveries that wait for a retry due now, for the next run of the job. It returns `202` with `{ "data": { "due": 3 }, "message": "..." }`, where `due` counts all the due deliveries of the tenant. A `dead_letter` delivery needs the replay route.
- Delivery is at least once: a receiver can get the same event again after a retry, a replay or an interrupted run. It must ignore the events it already handled, by `x-saas-event-id`, which is the same for every attempt and replay (also `id` in the body).
- The request is a `POST` with the JSON body `{ "id", "tenantId", "hook", "occurredAt", "payload" }` and two headers: `x-saas-event-id`, and `x-saas-signature: sha256=<hex>`, the HMAC-SHA256 of the body with the endpoint secret.
- A `2xx` answer is a success. Any other status, a timeout or a network error is a failed attempt. Redirects are not followed, so a `3xx` is a failed attempt.
- Retries come after 1, 5, 15 and 60 minutes. After 5 attempts the delivery is `dead_letter`.
- A URL that is refused at delivery time makes the delivery `dead_letter` at once, without retry.
- At most 64 KiB of the answer are read, and 4000 characters are kept.
- A run sends at most 50 deliveries per tenant and starts none after 10 seconds. The rest stays due for the next run.
- Endpoints take turns. One that does not answer is not called again in the same run. In the next runs it gets one delivery, after those of the others, until it answers.

Hooks:
- `webhooks:delivery.succeeded`
- `webhooks:delivery.failed`
- `webhooks:delivery.dead_letter`

---

## Workers Plugin

Base prefix: `/api/v1/apps/workers`

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/admin/stats` | Read worker queue counters |
| GET | `/admin/tasks` | List worker tasks (`?status=&taskType=&handlerKey=&limit=`, `limit` default 20, max 100) |
| GET | `/admin/tasks/:id` | Get one worker task |
| GET | `/admin/tasks/:id/attempts` | List attempt history for one task |
| POST | `/admin/tasks` | Enqueue worker task |
| POST | `/admin/tasks/:id/cancel` | Cancel pending/failed/processing task, unless a run is executing it |
| POST | `/admin/tasks/:id/requeue` | Requeue failed/dead-letter/cancelled/succeeded task |
| POST | `/admin/dispatch` | Make waiting retries due now (`{ "limit"? }`, default 20, max 100). Runs nothing |

Only owners and admins can use these routes. Other roles, custom ones included, get `403` `Forbidden`.

#### POST `/admin/tasks` body:

```json
{
  "taskType": "crm.sync",
  "handlerKey": "http_request",
  "payload": {
    "url": "https://example.com/sync",
    "method": "POST",
    "headers": { "x-source": "saas" },
    "body": { "full": true },
    "timeoutMs": 10000
  },
  "priority": 100,
  "maxAttempts": 5,
  "scheduledAt": "2026-03-01T08:00:00.000Z",
  "dedupeKey": "crm-sync-2026-03-01"
}
```

- `priority`: 1 to 1000 (default 100), lower first. `maxAttempts`: 1 to 50 (default 5).
- `payload` above is the one of `http_request`. `method` is `GET`, `POST` (default), `PUT`, `PATCH` or `DELETE`. `timeoutMs` is 10000 by default. A value above 15000 is accepted but lowered to 15000. Header names are sent in lower case.
- The payload of `hook_action` is `{ "hookName", "args"? }`, with `args` an array. The hook must be one of those listed under Hooks below, otherwise the route returns `400` `ValidationError`. The attempt fails when a listener of the hook fails, and the next attempt calls all the listeners again.
- Returns `201`, or `200` with the existing task when a pending, processing or failed task has the same `dedupeKey`. Parallel requests with the same key queue one task.
- `400` `ValidationError`: also for an `http_request` payload that is invalid or whose URL is refused, for a null character in `dedupeKey` or `payload`, and for half of a surrogate pair in `payload`.
- `503` `UrlCheckBusy`, with `Retry-After: 5`: an `http_request` task is created while the tenant already has a URL check running, or two other tenants have one, in the same API process. Send the request again.

`status` is `pending`, `processing`, `failed`, `succeeded`, `dead_letter` or `cancelled`. An unknown task returns `404` `TaskNotFound`. So do the cancel and requeue routes when the status of the task does not allow the action, or while a run is executing it.

`409` `TaskAlreadyQueued`: requeueing a task while another pending, processing or failed task has the same `dedupeKey`.

`503` `CoreFacadeUnavailable`: a core service the plugin needs is not available to it.

Feature gates:
- Disabled route features return `403` with `E_FEATURE_DISABLED`.
- `monitoring` gates stats/list/read/attempt routes.
- `enqueue` gates `POST /admin/tasks`.
- `manage` gates `POST /admin/tasks/:id/cancel`.
- `replay` gates `POST /admin/tasks/:id/requeue`.
- `dispatch` gates `POST /admin/dispatch` and the job: when it is off, no task runs.

Abilities enforced through core authz namespace `workers.`:
- `workers.task.enqueue`
- `workers.task.read`
- `workers.task.dispatch`
- `workers.task.manage`

Execution model:
- Generic queue with retries and dead-letter state.
- Only the job `workers:dispatch-tasks` runs tasks. Schedule it every minute (see "Tâches planifiées des plugins" in the README): without it nothing runs.
- `POST /admin/dispatch` makes up to `limit` tasks that wait for a retry due now, for the next run of the job. It returns `202` with `{ "data": { "due": 3 }, "message": "..." }`, where `due` counts all the due tasks of the tenant. A task scheduled for later keeps its time.
- A run executes at most 100 tasks per tenant and starts none after 10 seconds. The rest stays due for the next run.
- Execution is at least once: a task can run again after a retry, a requeue or an interrupted run. An `http_request` sends the header `x-saas-task-id`, the same for every attempt and after a requeue, which the payload cannot replace. The receiver must ignore the tasks it already handled.
- Tasks run by priority. Among equal priorities, the hosts of `http_request` tasks take turns. A host that does not answer is not called again in the same run. In the next runs it gets one task, after the others whatever its priority, until it answers.
- Handlers: `noop`, `fail_test`, `http_request`, `hook_action`.
- A failed task is retried after 1, 5, 15 and 60 minutes, then every 6 hours, until `maxAttempts`. It is then `dead_letter`.
- `http_request` only calls public HTTPS URLs. Refused: URLs with credentials, addresses that are not public (loopback, private, link-local, reserved, cloud metadata), and the ports 21, 22, 23, 25, 465, 587, 6379 and 11211. `http://localhost` is accepted outside production only.
- The URL is checked when the task is created and again when it runs. A name that does not resolve is accepted at creation. A URL refused when the task runs makes it `dead_letter` at once, without retry.
- `http_request` does not follow redirects: a `3xx` answer is a failed attempt. At most 64 KiB of the answer are read, and 4000 characters are kept.

Hooks:
- `workers:task.queued`
- `workers:task.succeeded`
- `workers:task.failed`
- `workers:task.dead_letter`

---

## Wiki Plugin

Base prefix: `/api/v1/apps/wiki`

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/spaces` | List wiki spaces |
| POST | `/spaces` | Create wiki space |
| PUT | `/spaces/:id` | Update wiki space |
| DELETE | `/spaces/:id` | Soft-delete wiki space |
| GET | `/pages` | List wiki pages (`?spaceId=&status=draft\|published&limit=`, `limit` 1-200, default 50) |
| POST | `/pages` | Create wiki page |
| GET | `/pages/:id` | Get wiki page |
| PUT | `/pages/:id` | Update wiki page |
| DELETE | `/pages/:id` | Soft-delete wiki page |
| POST | `/pages/:id/publish` | Publish page |
| POST | `/pages/:id/unpublish` | Unpublish page |
| GET | `/pages/:id/revisions` | List page revisions |
| POST | `/pages/:id/revisions/:revisionId/restore` | Restore page revision |
| POST | `/pages/:id/comments` | Comment on a page, through the collab plugin |
| POST | `/pages/:id/attachments` | Attach a file of the files plugin to a page |

Request bodies:
- `POST /spaces`: `{ "name", "description"?, "slug"? }`. `name` has at most 120 characters, `description` 2000.
- `POST /pages`: `{ "spaceId", "title", "body"?, "slug"? }`. `title` has at most 200 characters, `body` 1,000,000. Without `body`, or with an empty or `null` one, the page is created empty. A new page is a `draft`.
- `PUT /pages/:id`: at least one of `title`, `body` and `slug`. An empty or `null` `body` clears the page.
- `POST /pages/:id/comments`: `{ "body" }`, 10,000 characters at most.
- `POST /pages/:id/attachments`: `{ "fileId" }`, the id of a file uploaded with the files plugin.

Behavior:
- Deleting a space also deletes its pages.
- Restoring a revision returns `{ "data": { "page": { ... }, "restoredFrom": { ... } } }`, where `restoredFrom` is the revision.
- Both routes need the right to write pages.

Comments:
- `201` with `{ "data": { "resourceType": "wiki_page", "resourceId": 12 }, "message": "..." }`: the collab plugin created the comment. Read it with `GET /api/v1/apps/collab/comments?resource_type=wiki_page&resource_id=12`.
- `403` `E_FEATURE_DISABLED`: the tenant has not enabled the collab plugin.
- `403` `Forbidden`: the role may not write pages, or collab refuses the comment (its `comments` or `mentions` feature is off, or the role may not comment).
- `503` `IntegrationUnavailable`: the comment was not created for another reason, for example because collab does not run on the server.
- Members mentioned in the comment are notified by a job (see [Collab Plugin](#collab-plugin)).

Attachments:
- `201` with `{ "data": { "id", "tenantId", "pageId", "fileId", "attachedByUserId", "createdAt" }, "message": "..." }`. Attaching the same file again returns the same attachment.
- `403` `E_FEATURE_DISABLED`: the tenant has not enabled the files plugin.
- `404` `FileNotFound`: the tenant has no such file.
- `503` `IntegrationUnavailable`: the files plugin does not run on the server.
- No route lists or removes attachments. Downloading the file still needs the read right of the files plugin.

Errors:
- `400` `ValidationError`
- `403` `Forbidden`
- `404` `SpaceNotFound`, `PageNotFound`, `RevisionNotFound`, `FileNotFound`
- `503` `IntegrationUnavailable` (see above), `CoreFacadeUnavailable`: a core service the plugin needs is not available to it

Feature gates:
- Disabled route features return `403` with `E_FEATURE_DISABLED`.
- `spaces` gates all `/spaces` routes.
- `pages` gates all `/pages` CRUD routes.
- `publishing` gates publish/unpublish routes.
- `history` gates revision routes.
- `comments` gates comments integration route. Off by default.
- `attachments` gates attachment integration route. Off by default.

Abilities enforced through core authz namespace `wiki.`:
- `wiki.space.manage`
- `wiki.page.read`
- `wiki.page.write`
- `wiki.page.publish`
- `wiki.page.delete`

Roles, unless the plugin config sets other rights in `rbac.roles`:
- Owners and admins have every right.
- Members read and write pages. Writing includes restoring a revision.
- Viewers and custom roles only read.
- `rbac.roles.<role>` accepts `space_manage`, `page_read`, `page_write`, `page_publish` and `page_delete`. The owner always keeps `space_manage` and `page_read`.

Hooks:
- `wiki:space.created`
- `wiki:page.created`, `wiki:page.updated`, `wiki:page.deleted`, `wiki:page.published`
- `wiki:page.render` (filter): applied to the page returned by `GET /pages/:id`
- `wiki:page.comment.requested`: `{ tenantId, resourceType, resourceId, body, authorUserId, authorRole }`. A listener that cannot create the comment must throw
- `wiki:page.comment.allowed` (filter): value `true`, with the same payload. Return `false` to refuse the comment

---

## Calendar Plugin

Base prefix: `/api/v1/apps/calendar`

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/events` | List calendar events (`?from=&to=&limit=&order=`, `limit` 1-200, default 50) |
| POST | `/events` | Create event |
| GET | `/events/:id` | Get one event |
| PUT | `/events/:id` | Update event |
| DELETE | `/events/:id` | Soft-delete event |
| POST | `/events/:id/attendees` | Add attendee |
| DELETE | `/events/:id/attendees/:userId` | Remove attendee |
| POST | `/events/:id/rsvp` | RSVP for current user attendee row |
| POST | `/events/:id/reminders` | Schedule reminder |
| DELETE | `/events/:id/reminders/:reminderId` | Cancel reminder |
| POST | `/events/:id/recurrence` | Configure recurrence rule |
| DELETE | `/events/:id/recurrence` | Clear recurrence rule |
| GET | `/admin/booking/config` | Read booking page config |
| PUT | `/admin/booking/config` | Update booking page config |
| POST | `/admin/reminders/dispatch` | Send the due reminders now (`{ "limit"? }`, default 50, max 200) |
| GET | `/public/booking/:tenantId/:pageSlug/slots` | Public: list available slots for a date (`?date=YYYY-MM-DD`) |
| POST | `/public/booking/:tenantId/:pageSlug/reservations` | Public: reserve one slot |

`from`, `to` and `order` apply to the start of the event. `order` is `asc` (default) or `desc`: another value returns `400` `ValidationError`. The calendar page lists an event that is still running with the upcoming ones.

Request bodies:
- `POST /events`: `{ "title", "startAt", "endAt", "description"?, "location"?, "timezone"?, "isAllDay"?, "organizerUserId"? }`. `endAt` must be after `startAt`.
- `POST /events/:id/attendees`: `{ "userId" }` or `{ "externalEmail" }`, with an optional `displayName`.
- `POST /events/:id/rsvp`: `{ "status": "accepted" }`, `declined` or `tentative`.
- `POST /events/:id/reminders`: `{ "minutesBeforeStart", "recipientUserId"? }`. `minutesBeforeStart` goes from 1 to 10080.
- `POST /events/:id/recurrence`: `{ "rrule" }`.

Errors:
- `400` `ValidationError`
- `403` `Forbidden`
- `404` `EventNotFound`
- `503` `CoreFacadeUnavailable`: a core service the plugin needs is not available to it

Feature gates:
- Disabled route features return `403` with `E_FEATURE_DISABLED`.
- `events` gates event CRUD routes.
- `attendees` gates attendee and RSVP routes.
- `reminders` gates reminder CRUD, the dispatch route and the job: when it is off, no reminder is sent.
- `recurrence` gates recurrence set/clear routes. Off by default.
- `booking` gates `/admin/booking/config` read/update and both public booking routes.
- Public booking routes return `403` `PluginDisabled` when the tenant has not enabled the plugin.

Abilities enforced through core authz namespace `calendar.`:
- `calendar.event.create`
- `calendar.event.read`
- `calendar.event.update`
- `calendar.event.delete`
- `calendar.event.manage_attendees`
- `calendar.reminder.manage`

Roles, unless the plugin config sets other rights in `rbac.roles`:
- Owners and admins have every right.
- Members create events, read all of them and update those they organize.
- Viewers and custom roles only read. An attendee of any role with read access can RSVP.
- `rbac.roles.<role>` accepts `event_create`, `event_read`, `event_update`, `event_delete`, `event_manage_attendees` and `reminder_manage`. Even with these rights, other roles than owner and admin only change the events they organize.
- Only owners and admins can update the booking page and dispatch reminders.

Reminders:
- The job `calendar:send-reminders` sends the due reminders, 200 per tenant and run. Schedule it every minute (see "Tâches planifiées des plugins" in the README): without it no reminder is sent automatically.
- `POST /admin/reminders/dispatch` does the same at once for the current tenant. It returns `{ "data": { "processed", "sent", "failed", "retryScheduled", "expired" }, "message": "..." }`.
- The recipient gets a `calendar.event.reminder` notification that links to `/apps/calendar`. With the notifications plugin, a recipient can switch this type off.
- The notification gives the start in the time zone of the event, or in UTC when that zone is not valid.
- No reminder is sent once the event has ended, or more than 5 minutes after it started. Such a reminder becomes `failed` and counts in `expired`.
- A failed attempt is retried after 1, 5, 15 and 60 minutes. After 5 attempts the reminder is `failed` and is not tried again.
- Changing the start time of the event makes its unsent reminders pending again, with 5 new attempts. A reminder already sent goes out again only when its new time is still to come.

Booking behavior:
- `PUT /admin/booking/config` body: `{ "booking": { "enabled", "pageSlug", "title", "description", "timezone", "organizerUserId", "slotDurationMinutes", "bufferBeforeMinutes", "bufferAfterMinutes", "advanceNoticeMinutes", "maxDaysAhead", "availability": [{ "dayOfWeek": 1, "windows": [{ "start": "09:00", "end": "17:00" }] }] } }`. The page is off until `enabled` is `true`.
- `slotDurationMinutes` is tenant-configured by admin, from 15 to 180. Out-of-range numbers are replaced by the default value, not refused.
- The response is `{ "data": { "booking": { ... }, "publicUrlPath": "/book/{tenantId}/{pageSlug}" } }`.
- The `date` of a slot request, the days and the windows of `availability` are in UTC. `timezone` is stored with the booking and shown, but it does not shift the slots.
- `bufferBeforeMinutes` and `bufferAfterMinutes` keep time free around every confirmed event, those of the day before and after included.
- The slots route returns `{ "data": { "title", "timezone", "slotDurationMinutes", "date", "slots": [{ "startAt", "endAt" }] } }`, with the tenant, slug and description of the page.
- Public reservations are accepted only for generated slots matching that duration exactly.
- Reservation body: `{ "name", "email", "startAt", "notes"? }`. Returns `201` with `{ "data": { "eventId", "startAt", "endAt", "guest" } }`.
- The public routes need no sign-in. Like all public plugin routes, they accept 20 requests per minute per IP.
- A client address (a /64 network for IPv6) can send 10 reservation requests per hour to a tenant, failed ones included. The next one returns `429` `RateLimited`. Each API process counts its own.
- An e-mail address can hold 3 upcoming reservations with a tenant. The next one returns `400` `ReservationFailed`. Events that a member invited the guest to do not count.
- Two visitors cannot get the same slot: a slot that is taken or not offered returns `400` `ReservationFailed`.
- An unknown or disabled page returns `404` `BookingPageNotFound`.

Hooks:
- `calendar:event.created`, `calendar:event.updated`, `calendar:event.deleted`
- `calendar:event.rsvp.updated`
- `calendar:event.reminder.sent`

---

## Admin - Subscription Tiers

### List Subscription Tiers

```
GET /api/v1/admin/tiers
```

**Authentication:** Admin required

**Response:** ordered by level.
```json
{
  "data": [
    {
      "id": 2,
      "slug": "pro",
      "name": "Pro",
      "description": null,
      "level": 1,
      "maxTeamMembers": 5,
      "priceMonthly": "999.00",
      "yearlyDiscountPercent": 20,
      "features": { "support": "email" },
      "isActive": true,
      "plugins": ["mcp"],
      "inheritedPlugins": [
        { "pluginId": "notes", "fromTier": { "id": 1, "slug": "free", "name": "Free" } }
      ],
      "createdAt": "2024-01-01T00:00:00.000Z",
      "updatedAt": "2024-01-01T00:00:00.000Z"
    }
  ]
}
```

`plugins` are the plugins the tier includes itself. `inheritedPlugins` are those it includes through a tier of a lower `level` (not one of the same level), each with the lowest tier that includes it; a deactivated tier still passes its plugins up. A plugin that is no longer registered is left out of both, and saving the tier's `plugins` removes it. A workspace whose current tier includes a plugin, either way, has it enabled; below that tier the plugin is off. A plugin that no tier includes is enabled per workspace (`POST /api/v1/plugins/:pluginId/enable`). See "Plugins Included in Subscription Tiers" in [plugin-development.md](plugin-development.md).

### List the Plugins a Tier Can Include

```
GET /api/v1/admin/tiers/plugins
```

**Authentication:** Admin required

**Response:** every registered plugin except the main-app plugin.
```json
{
  "data": [{ "pluginId": "mcp", "displayName": "MCP" }]
}
```

### Create Subscription Tier

```
POST /api/v1/admin/tiers
```

**Authentication:** Admin required

**Request Body:**
```json
{
  "slug": "pro",
  "name": "Pro",
  "level": 1,
  "maxTeamMembers": 5,
  "priceMonthly": 999,
  "yearlyDiscountPercent": 20,
  "features": { "support": "email" },
  "isActive": true,
  "plugins": ["mcp"]
}
```

`slug` (1 to 20 characters, stored in lower case), `name` (1 to 50 characters) and `level` (0 or more) are required. `plugins` lists the plugins the tier includes itself: IDs from `GET /api/v1/admin/tiers/plugins`, each once. Level 0 means that the tenant does not pay, so a tier with a `priceMonthly` above 0 needs a level of 1 or more.

**Response (201):** the tier without its dates, with `plugins` and `inheritedPlugins`, and a `message`.

**Errors:**
- `400` `ValidationError` - A tier with a price has level 0
- `409` `ConflictError` - The slug is already used
- `422` - A plugin is not registered, is the main-app plugin, or is listed twice

### Update Subscription Tier

```
PUT /api/v1/admin/tiers/:id
```

**Authentication:** Admin required

**Request Body:** the fields of creation except `slug`, all optional. `null` clears `maxTeamMembers`, `priceMonthly`, `yearlyDiscountPercent` and `features`. `plugins` replaces the plugins the tier includes itself (`[]` removes them all); without it they stay. The change applies to the workspaces of the tier and of the higher tiers at their next request.

**Response:** the tier without its dates, with `plugins` and `inheritedPlugins`, and a `message`.

**Errors:**
- `400` `ValidationError` - The request changes the level or the price, and the tier would have a price and level 0
- `422` - A plugin is not registered, is the main-app plugin, or is listed twice

### Delete Subscription Tier

```
DELETE /api/v1/admin/tiers/:id
```

**Authentication:** Admin required

**Response:** `{ "message": "Tier deleted successfully" }`

**Errors:** `409` `ConflictError` - Subscriptions (past ones included) or products still use the tier; `message` tells how many, and to deactivate it (`isActive`) instead. An unused `free` tier must be deactivated first, because tenants without a subscription use it

#### Without a free tier

The `free` tier is optional. Once it is deactivated or deleted:

- A tenant without a subscription has "No plan": level 0, no features, and 1 as the limit of members, pending invitations and auth tokens (per tenant and per user), unless the administrator set other limits on the tenant. It never gets another tier. The API still reports its tier as `free`, with `"id": 0`, `"name": "No plan"` and `"isActive": false` in `effectiveSubscriptionTier`, and `"subscriptionTierName": "No plan"` in the admin tenant list.
- A subscription that expires or ends is not replaced by a free one.
- Members who already joined and tokens that exist stay; nothing can be added above the limit.
- A tenant with an active subscription to a deactivated `free` tier keeps the limits of that tier, as with any other deactivated tier. No deactivated tier can be assigned by an administrator or bought. A checkout paid after the deactivation, and a plan change at the provider, are still honoured.

Activating the tier again, or creating a tier with the slug `free`, restores it for all tenants without a subscription.

---

## Billing

The tier and subscription endpoints read local records without requiring payment credentials. Prices and payment customer records use the configured provider, which defaults to Stripe. Checkout, portal access and cancellation still require provider credentials.

Every endpoint except the tier list requires the `X-Tenant-ID` header, with the same tenant as `tenantId` in the request; otherwise it returns `400` `TenantMismatch`. "Tenant admin" means the owner or an admin of the tenant.

Subscribing requires the `subscription:upgrade` permission (owner and admins). Opening the portal (`billing:manage`) and cancelling (`subscription:cancel`) are reserved for the owner. Other members get `403` `RbacDenied` with the `deniedActions`.

### Get Subscription Tiers

Get the active subscription tiers with their active prices at the configured provider.

```
GET /api/v1/billing/tiers
```

**Authentication:** Not required

**Response:**
```json
{
  "data": [
    {
      "tier": {
        "id": 1,
        "slug": "free",
        "name": "Free",
        "description": null,
        "level": 0,
        "maxTeamMembers": 1,
        "priceMonthly": "0.00",
        "yearlyDiscountPercent": 0,
        "features": {},
        "isActive": true
      },
      "prices": [
        {
          "id": 1,
          "interval": "month",
          "currency": "usd",
          "unitAmount": 0,
          "taxBehavior": "inclusive",
          "isActive": true,
          "trialDays": null
        }
      ]
    }
  ]
}
```

`trialDays` is the free trial a new subscription to the price starts with, in days, or `null` for none. A workspace that already had a trial gets none: see `trialAvailable` in [Get Current Subscription](#get-current-subscription).

### Create Checkout Session

Create a checkout session for subscription purchase. **Tenant is the billing unit** - all subscriptions are scoped to tenants.

```
POST /api/v1/billing/checkout
```

**Authentication:** Required (must be tenant admin)

**Request Body:**
```json
{
  "priceId": 1,
  "tenantId": 1,                   // Required: tenant to subscribe
  "discountCode": "SUMMER20"       // Optional: discount code to apply
}
```

**Response:**
```json
{
  "data": {
    "sessionId": "cs_xxx",
    "url": "https://checkout.stripe.com/..."
  }
}
```

The discount applies to the first payment only. Its use is counted when the payment is confirmed.

When the price has a `trialDays` and the tenant never had a trial, the subscription starts with that free trial. With Stripe the card is still collected at checkout (`payment_method_collection: 'always'`) and charged when the trial ends; Polar collects it as well. A tenant gets only one trial: a subscription that started with one is recorded with its `trialEndsAt` when its checkout webhook arrives, past subscriptions included, and later checkouts start without a trial.

**Errors:**
- `409` `SubscriptionConflict` - The tenant already has a paid subscription at a payment provider; change it in the customer portal
- `400` `InvalidDiscountCode` - The code cannot be used for this price or tenant
- `400` `DiscountNotSupported` - The payment provider cannot apply this discount
- `400` `CheckoutError` - The price does not exist or is inactive, offers a trial that the provider cannot start, the provider is not configured, or it refused the request (its own message is only logged)

### Create Customer Portal Session

Create a session to manage billing in the customer portal.

```
POST /api/v1/billing/portal
```

**Authentication:** Required (must be the tenant owner)

**Request Body:**
```json
{
  "returnUrl": "https://example.com/billing", // Optional
  "tenantId": 1                    // Required: tenant to manage billing for
}
```

A `returnUrl` outside the app origin is replaced by the billing page.

**Response:**
```json
{
  "data": {
    "url": "https://billing.stripe.com/..."
  }
}
```

Workspaces of one owner can share a billing account. Only the owner of all of them can then open the portal.

**Errors:** `400` `PortalError` - No billing account yet, a shared billing account, a provider that is not configured, or a refusal by the provider

### Get Current Subscription

Get the tenant's current subscription status.

```
GET /api/v1/billing/subscription
```

**Authentication:** Required (must be tenant member)

**Query Parameters:**
- `tenantId` (required): ID of the tenant

**Response:**
```json
{
  "data": {
    "subscription": {
      "id": 1,
      "tenantId": 1,
      "tier": {
        "id": 2,
        "slug": "tier1",
        "name": "Pro",
        "level": 1,
        "maxTeamMembers": 20,
        "priceMonthly": "1999.00",
        "yearlyDiscountPercent": 20,
        "features": {"support": "email"},
        "isActive": true
      },
      "status": "active",
      "startsAt": "2024-01-01T00:00:00.000Z",
      "expiresAt": "2025-01-01T00:00:00.000Z",
      "willRenew": true,
      "willPause": false,
      "providerName": "stripe",
      "providerSubscriptionId": "sub_xxx",
      "createdAt": "2024-01-01T00:00:00.000Z",
      "updatedAt": "2024-01-01T00:00:00.000Z"
    },
    "canManage": true,
    "hasPaymentMethod": true,
    "trialAvailable": false
  }
}
```

`subscription` is `null` when there is none, and as soon as a trial has ended. `willRenew` tells what happens at `expiresAt`: `true` when the payment provider renews the subscription, `false` when access ends, because the subscription was cancelled, will pause or was granted for a limited time without a provider. `willPause` is `true` when the provider pauses it at `expiresAt` (Paddle only): the provider can bill again later, so it can still be cancelled. `canManage` and `hasPaymentMethod` are both `true` when the caller is the tenant owner and the tenant has a payment customer at the provider. `trialAvailable` is `false` once the tenant has had a free trial: its next checkout starts without one, so a page should not announce the `trialDays` of a price.

### Cancel Subscription

Cancel the current subscription.

```
POST /api/v1/billing/cancel
```

**Authentication:** Required (must be the tenant owner)

**Request Body:**
```json
{
  "tenantId": 1                    // Required: tenant to cancel subscription for
}
```

**Response:**
```json
{
  "data": null,
  "message": "Your subscription will not renew. You keep access until 2025-01-01."
}
```

The subscription stays active until the end of the paid period, with `willRenew` set to `false`. A scheduled pause is replaced by the cancellation. Cancelling a subscription that is already cancelled at the provider succeeds. `message` tells until when access continues.

**Errors:**
- `400` `NoSubscription` - The tenant has no active subscription
- `400` `NotManaged` - The subscription does not come from a payment provider
- `400` `CancelError` - The provider is not configured or refused the request

### Validate Discount Code

Validate a discount code before checkout.

```
POST /api/v1/billing/validate-discount-code
```

**Authentication:** Required (must be tenant member)

**Request Body:**
```json
{
  "code": "SUMMER20",
  "priceId": 1,
  "tenantId": 1                    // Required: tenant to validate against
}
```

**Response:**
```json
{
  "data": {
    "valid": true,
    "discountCode": {
      "id": 1,
      "code": "SUMMER20",
      "description": "Summer sale",
      "discountType": "percent",
      "discountValue": "20.00",
      "currency": null
    },
    "originalAmount": 1000,
    "discountedAmount": 800,
    "discountApplied": 200
  }
}
```

A code that cannot be used also returns `200`, with `valid` set to `false`, the reason in `data.message`, no `discountCode` and a `discountApplied` of `0`.

### Redeem Coupon

Redeem a coupon to add credit to the tenant's balance.

```
POST /api/v1/billing/redeem-coupon
```

**Authentication:** Required (must be tenant admin)

**Request Body:**
```json
{
  "code": "GIFT50",
  "tenantId": 1                    // Required: tenant to add credit to
}
```

**Response:**
```json
{
  "data": {
    "success": true,
    "creditAmount": "5000.00",
    "currency": "usd",
    "newBalance": 5000,
    "tenantId": 1
  },
  "message": "Successfully added 50 USD to tenant balance"
}
```

The balance is informative: it is not deducted from checkouts or invoices.

**Errors:**
- `403` `Forbidden` - The caller is not a tenant admin
- `400` `RedemptionError` - The code cannot be used. The message is the same for an unknown, expired, inactive or redeemed code
- `400` `CurrencyMismatch` - The balance is in another currency; the coupon stays usable

### Get Balance

Get the current credit balance for a tenant.

```
GET /api/v1/billing/balance
```

**Authentication:** Required (must be tenant member)

**Query Parameters:**
- `tenantId` (required): Get balance for the specified tenant

**Response:**
```json
{
  "data": {
    "balance": 5000,
    "currency": "usd",
    "tenantId": 1
  }
}
```

---

## Admin - Discount Codes

Admin endpoints for managing discount codes. Requires admin role.

### List Discount Codes

```
GET /api/v1/admin/discount-codes
```

**Authentication:** Required (Admin)

**Response:**
```json
{
  "data": [
    {
      "id": 1,
      "code": "SUMMER20",
      "description": "Summer sale",
      "discountType": "percent",
      "discountValue": "20.00",
      "currency": null,
      "minAmount": null,
      "maxUses": 100,
      "maxUsesPerTenant": 1,
      "timesUsed": 5,
      "expiresAt": "2024-12-31T23:59:59.000Z",
      "isActive": true,
      "createdAt": "2024-01-01T00:00:00.000Z",
      "updatedAt": "2024-01-01T00:00:00.000Z"
    }
  ]
}
```

### Get Discount Code

```
GET /api/v1/admin/discount-codes/:id
```

**Authentication:** Required (Admin)

**Response:** the discount code as in the list, with its `usages`:
```json
{
  "usages": [
    {
      "id": 1,
      "tenantId": 1,
      "tenantName": "Acme Corp",
      "userId": 1,
      "userEmail": "user@example.com",
      "usedAt": "2024-01-01T00:00:00.000Z",
      "checkoutSessionId": "cs_xxx"
    }
  ]
}
```

### Create Discount Code

```
POST /api/v1/admin/discount-codes
```

**Authentication:** Required (Admin)

**Request Body:**
```json
{
  "code": "SUMMER20",                      // 3 to 50 characters, stored in upper case
  "description": "Summer sale",           // Optional
  "discountType": "percent",               // "percent" | "fixed"
  "discountValue": 20,                     // Percentage (at most 100) or cents
  "currency": "usd",                       // Required for "fixed" type
  "minAmount": 1000,                       // Optional: minimum order in cents
  "maxUses": 100,                          // Optional: total usage limit
  "maxUsesPerTenant": 1,                   // Optional: per-tenant limit
  "expiresAt": "2024-12-31",               // Optional: expiration date, not before today
  "isActive": true                         // Optional: defaults to true
}
```

**Response (201):** the discount code, and a `message`.

**Errors:**
- `400` `ValidationError` - A percentage above 100, or a `fixed` discount without `currency`
- `409` `ConflictError` - The code already exists

### Update Discount Code

```
PUT /api/v1/admin/discount-codes/:id
```

**Authentication:** Required (Admin)

**Request Body:** Same as create (all fields optional). A `fixed` discount must still have a `currency` after the update. `expiresAt` can be in the past. `null` clears `description`, `currency`, `minAmount`, `maxUses`, `maxUsesPerTenant` and `expiresAt`.

**Errors:** same as creation.

### Delete Discount Code

```
DELETE /api/v1/admin/discount-codes/:id
```

**Authentication:** Required (Admin)

**Response:** `200` with a `message`.

---

## Admin - Coupons

Admin endpoints for managing single-use coupons. Requires admin role.

### List Coupons

```
GET /api/v1/admin/coupons
```

**Authentication:** Required (Admin)

**Response:**
```json
{
  "data": [
    {
      "id": 1,
      "code": "GIFT50",
      "description": "Gift coupon",
      "creditAmount": "5000.00",
      "currency": "usd",
      "expiresAt": "2024-12-31T23:59:59.000Z",
      "isActive": true,
      "redeemedByUserId": null,
      "redeemedByUserEmail": null,
      "redeemedForTenantId": null,
      "redeemedForTenantName": null,
      "redeemedAt": null,
      "createdAt": "2024-01-01T00:00:00.000Z",
      "updatedAt": "2024-01-01T00:00:00.000Z"
    }
  ]
}
```

### Get Coupon

```
GET /api/v1/admin/coupons/:id
```

**Authentication:** Required (Admin)

**Response:** the coupon as in the list.

### Create Coupon

```
POST /api/v1/admin/coupons
```

**Authentication:** Required (Admin)

**Request Body:**
```json
{
  "code": "GIFT50",                        // 6 to 50 characters
  "description": "Gift coupon",           // Optional
  "creditAmount": 5000,                    // Amount in cents, at least 1
  "currency": "usd",                       // Optional: defaults to "usd"
  "expiresAt": "2024-12-31",               // Optional: expiration date, not before today
  "isActive": true                         // Optional: defaults to true
}
```

**Response (201):** the coupon without `redeemedByUserEmail` and `redeemedForTenantName`, and a `message`.

**Errors:** `409` `ConflictError` - The code already exists

### Update Coupon

```
PUT /api/v1/admin/coupons/:id
```

**Authentication:** Required (Admin)

**Request Body:** Same as create (all fields optional), except that `expiresAt` can be in the past, and `null` clears `description` and `expiresAt`. An older coupon can have a code of less than 6 characters: leave `code` out to keep it.

**Response:** same as creation.

**Errors:**
- `400` `ValidationError` - The coupon has been redeemed
- `409` `ConflictError` - The code already exists

### Delete Coupon

```
DELETE /api/v1/admin/coupons/:id
```

**Authentication:** Required (Admin)

**Response:** `200` with a `message`.

---

## Admin - Users

Admin endpoints for managing users.

### List Users

```
GET /api/v1/admin/users
```

**Authentication:** Required (Admin)

**Query Parameters:**
- `page`: Page number (default: 1)
- `limit`: Users per page (default: 20, at most 100)

**Response:** newest first. The tier is the one of the current tenant of the user, as in [the tenant list](#list-tenants).
```json
{
  "data": [
    {
      "id": 1,
      "email": "user@example.com",
      "fullName": "John Doe",
      "role": "user",
      "subscriptionTier": "free",
      "subscriptionExpiresAt": null,
      "currentTenantId": 1,
      "currentTenantName": "Personal Workspace",
      "currentTenantType": "personal",
      "emailVerified": true,
      "emailVerifiedAt": "2024-01-01T00:00:00.000Z",
      "mfaEnabled": false,
      "avatarUrl": null,
      "createdAt": "2024-01-01T00:00:00.000Z",
      "updatedAt": "2024-01-01T00:00:00.000Z"
    }
  ],
  "meta": { "total": 1, "perPage": 20, "currentPage": 1, "lastPage": 1, "firstPage": 1 }
}
```

---

## Admin - Tenants

Admin endpoints for managing tenants.

### List Tenants

```
GET /api/v1/admin/tenants
```

**Authentication:** Required (Admin)

**Query Parameters:**
- `page`: Page number (default: 1)
- `limit`: Tenants per page (default: 20, at most 100)

**Response:** newest first. A subscription that a payment provider bills keeps its tier after `subscriptionExpiresAt`, until the provider reports its renewal or its end.
```json
{
  "data": [
    {
      "id": 1,
      "name": "Acme Corp",
      "slug": "acme-corp",
      "type": "team",
      "subscriptionTier": "free",
      "subscriptionTierName": "Free",      // "No plan" without a subscription and without an active free tier
      "subscriptionExpiresAt": null,
      "ownerId": 1,
      "ownerEmail": "owner@example.com",
      "memberCount": 3,
      "maxMembers": null,
      "quotaOverrides": {},
      "balance": 5000,
      "balanceCurrency": "usd",
      "createdAt": "2024-01-01T00:00:00.000Z",
      "updatedAt": "2024-01-01T00:00:00.000Z"
    }
  ],
  "meta": { "total": 1, "perPage": 20, "currentPage": 1, "lastPage": 1, "firstPage": 1 }
}
```

### Update Tenant Tier

```
PUT /api/v1/admin/tenants/:id/tier
```

**Authentication:** Required (Admin)

**Request Body:**
```json
{
  "subscriptionTier": "tier1",             // Slug of the tier
  "subscriptionExpiresAt": "2025-12-31"    // Optional; ignored for "free"
}
```

**Response:** `data` with `id`, `name`, `subscriptionTier` and `subscriptionExpiresAt`, and a `message`.

`free` is always accepted. Without an active `free` tier it only ends the current subscription, and the tenant has "No plan".

A subscription that a payment provider bills is not cancelled there: cancel it at the provider too, see [replaced subscriptions](#replaced-subscriptions).

**Errors:** `400` `ValidationError` - Unknown or inactive tier

### Get Tenant Quotas

```
GET /api/v1/admin/tenants/:id/quotas
```

**Authentication:** Required (Admin)

**Response:**
```json
{
  "data": {
    "tenantId": 1,
    "maxMembers": null,
    "quotaOverrides": {
      "maxPendingInvitations": 25,
      "maxAuthTokensPerTenant": 500,
      "maxAuthTokensPerUser": 100
    },
    "effectiveLimits": {
      "members": 20,
      "pendingInvitations": 25,
      "authTokensPerTenant": 500,
      "authTokensPerUser": 100
    }
  }
}
```

### Update Tenant Quotas

```
PUT /api/v1/admin/tenants/:id/quotas
```

**Authentication:** Required (Admin)

**Request Body:**
```json
{
  "maxMembers": 25,
  "maxPendingInvitations": 25,
  "maxAuthTokensPerTenant": 500,
  "maxAuthTokensPerUser": 100
}
```

Each limit is a whole number of at least 1, or `null` to use the default. Anything else returns `422`.

---

## Admin - Users (Additional Actions)

### Verify User Email

Manually verify a user's email address.

```
POST /api/v1/admin/users/:id/verify-email
```

**Authentication:** Required (Admin)

**Response:** `data` with `id`, `email`, `emailVerified` and `emailVerifiedAt`, and a `message`.

**Errors:** `400` `ValidationError` - The email is already verified

### Unverify User Email

Remove email verification from a user.

```
POST /api/v1/admin/users/:id/unverify-email
```

**Authentication:** Required (Admin)

**Response:** same as verification.

**Errors:** `400` `ValidationError` - The email is not verified

### Update User Tier

Changes the tier of the current tenant of the user.

```
PUT /api/v1/admin/users/:id/tier
```

**Authentication:** Required (Admin)

**Request Body:**
```json
{
  "subscriptionTier": "tier1",             // Slug of the tier
  "subscriptionExpiresAt": "2025-12-31"    // Optional; ignored for "free"
}
```

**Response:** `data` with `id`, `email`, `tenantId`, `subscriptionTier` and `subscriptionExpiresAt`, and a `message`.

`free` is always accepted. Without an active `free` tier it only ends the current subscription, and the tenant has "No plan".

A subscription that a payment provider bills is not cancelled there: cancel it at the provider too, see [replaced subscriptions](#replaced-subscriptions).

**Errors:** `400` `ValidationError` - The user has no current tenant, or the tier is unknown or inactive

### Delete User

```
DELETE /api/v1/admin/users/:id
```

**Authentication:** Required (Admin)

Deletes the user and their personal workspace.

**Errors:**
- `400` `ValidationError` - Admins cannot delete their own account here
- `409` `ConflictError` - The user owns a team workspace, their personal workspace has other members or a subscription that the payment provider bills or can bill again (active, paused, or replaced but [not cancelled there](#replaced-subscriptions)), or other records still depend on the user

---

## Admin - Products

Admin endpoints for managing payment products (Stripe integration). Requires admin role.

### List Products

```
GET /api/v1/admin/products
```

**Authentication:** Required (Admin)

**Response:**
```json
{
  "data": [
    {
      "id": 1,
      "tierId": 2,
      "tierSlug": "tier1",
      "tierName": "Pro",
      "provider": "stripe",
      "providerProductId": "prod_xxx",
      "prices": [
        {
          "id": 1,
          "interval": "month",
          "currency": "usd",
          "unitAmount": 1999,
          "taxBehavior": "exclusive",
          "isActive": true,
          "trialDays": null,
          "providerPriceId": "price_xxx"
        }
      ],
      "createdAt": "2024-01-01T00:00:00.000Z",
      "updatedAt": "2024-01-01T00:00:00.000Z"
    }
  ]
}
```

### Create Product

Link a Stripe product to a subscription tier.

```
POST /api/v1/admin/products
```

**Authentication:** Required (Admin)

**Request Body:**
```json
{
  "tierId": 2,
  "provider": "stripe",
  "providerProductId": "prod_xxx"
}
```

`provider` is `stripe`, `paddle`, `lemonsqueezy` or `polar`. `providerProductId` has at most 255 characters.

**Response (201):** the product without `prices` and dates, and a `message`.

**Errors:**
- `404` `NotFoundError` - Unknown tier
- `409` `ConflictError` - The tier already has a product for this provider, or the provider product is already linked

### Update Product

```
PUT /api/v1/admin/products/:id
```

**Authentication:** Required (Admin)

**Request Body:**
```json
{
  "providerProductId": "prod_yyy"
}
```

**Response:** same as creation.

**Errors:** `409` `ConflictError` - The provider product is already linked

### Delete Product

```
DELETE /api/v1/admin/products/:id
```

**Authentication:** Required (Admin)

Also deletes the prices of the product.

**Response:** `200` with a `message`.

---

## Admin - Prices

Admin endpoints for managing payment prices (Stripe integration). Requires admin role.

### List Prices

```
GET /api/v1/admin/prices
```

**Authentication:** Required (Admin)

**Query Parameters:**
- `productId` (optional): Only the prices of this product

**Response:**
```json
{
  "data": [
    {
      "id": 1,
      "productId": 1,
      "tierSlug": "tier1",
      "tierName": "Pro",
      "provider": "stripe",
      "providerPriceId": "price_xxx",
      "interval": "month",
      "currency": "usd",
      "unitAmount": 1999,
      "taxBehavior": "exclusive",
      "isActive": true,
      "trialDays": 14,
      "createdAt": "2024-01-01T00:00:00.000Z",
      "updatedAt": "2024-01-01T00:00:00.000Z"
    }
  ]
}
```

### Create Price

Link a Stripe price to a product.

```
POST /api/v1/admin/prices
```

**Authentication:** Required (Admin)

**Request Body:**
```json
{
  "productId": 1,
  "provider": "stripe",
  "providerPriceId": "price_xxx",
  "interval": "month",
  "currency": "usd",
  "unitAmount": 1999,
  "taxBehavior": "exclusive",
  "isActive": true,
  "trialDays": 14
}
```

`interval` is `month` or `year`. `taxBehavior` is `inclusive` or `exclusive` (default). `isActive` defaults to `true`. `provider` is the provider of the product. `providerPriceId` has at most 255 characters. `trialDays` is an optional free trial, a whole number of days from 1 to 365; `null` or absent means no trial.

Only the checkouts of Stripe and Polar can start a trial (`CHECKOUT_TRIAL_PROVIDERS` in `@saas/shared`). Paddle and LemonSqueezy configure trials on their own price or variant, so a `trialDays` on their prices is refused: configure the trial there instead. Don't also configure a trial on a Stripe price or a Polar product: it would not be limited to one per tenant.

**Response (201):** the price without its dates, and a `message`.

**Errors:**
- `404` `NotFoundError` - Unknown product
- `400` `ProviderMismatch` - The product belongs to another provider
- `400` `TrialNotSupported` - A `trialDays` for a provider whose checkout cannot start a trial
- `422` - Invalid fields, such as a `trialDays` that is not a whole number from 1 to 365
- `409` `ConflictError` - The provider price is already linked

### Update Price

```
PUT /api/v1/admin/prices/:id
```

**Authentication:** Required (Admin)

**Request Body** (all optional): `providerPriceId`, `unitAmount`, `taxBehavior`, `isActive`, `trialDays` (`null` removes the trial). A new trial length applies to the checkouts that follow, not to running subscriptions.
```json
{
  "isActive": false
}
```

**Response:** same as creation.

**Errors:** `400` `TrialNotSupported`, `422` as for creation; `409` `ConflictError` - The provider price is already linked

### Delete Price

```
DELETE /api/v1/admin/prices/:id
```

**Authentication:** Required (Admin)

**Response:** `200` with a `message`.

---

## Admin - Plugin Purchasable Prices

One-off purchases sold by plugins (for example credit packs). A plugin declares SKUs in `plugin.meta.json` (`purchasables`, requires the `app:billing:purchase` capability); admins map each SKU to a provider price here. Each SKU has at most one price per provider, and a provider price can only be mapped once. Requires admin role.

`providerPriceId` is the provider object used at checkout: Stripe price ID, Paddle price ID, LemonSqueezy variant ID, or Polar product ID. The provider product must be a one-time (non-recurring) item.

### List Purchasable Prices

```
GET /api/v1/admin/purchasable-prices?pluginId=nodium-flow
```

**Authentication:** Required (Admin)

**Query:** `pluginId` (optional) filters by plugin.

**Response:**
```json
{
  "data": [
    {
      "id": 1,
      "pluginId": "nodium-flow",
      "sku": "credits-500",
      "displayName": "500 credits",
      "provider": "stripe",
      "providerPriceId": "price_xxx",
      "currency": "usd",
      "unitAmount": 1999,
      "isActive": true,
      "createdAt": "2026-12-02T00:00:00.000Z",
      "updatedAt": null
    }
  ]
}
```

`displayName` comes from the plugin manifest and is `null` when the SKU is no longer declared.

### Create Purchasable Price

```
POST /api/v1/admin/purchasable-prices
```

**Authentication:** Required (Admin)

**Request Body:**
```json
{
  "pluginId": "nodium-flow",
  "sku": "credits-500",
  "provider": "stripe",
  "providerPriceId": "price_xxx",
  "currency": "usd",
  "unitAmount": 1999,
  "isActive": true
}
```

**Errors:** `400 UnknownPurchasable` when the plugin does not declare the SKU; `409 ConflictError` when the SKU already has a price for this provider or the provider price is already mapped.

### Update Purchasable Price

```
PUT /api/v1/admin/purchasable-prices/:id
```

**Authentication:** Required (Admin)

**Request Body** (all optional): `providerPriceId`, `unitAmount`, `isActive`. Plugin, SKU, provider and currency cannot change.

### Delete Purchasable Price

```
DELETE /api/v1/admin/purchasable-prices/:id
```

**Authentication:** Required (Admin)

Recorded purchases keep their plugin and SKU; their price reference is cleared.

### Purchase fulfilment (webhooks)

Plugin purchase checkouts carry `tenant_id`, `purchase_price_id` and `purchased_by` metadata. The existing provider webhooks fulfil them:

| Provider | Event |
|----------|-------|
| Stripe | `checkout.session.completed` (paid), `checkout.session.async_payment_succeeded` |
| Paddle | `transaction.completed` |
| LemonSqueezy | `order_created` (status `paid`) |
| Polar | `order.created` / `order.paid` (status `paid`) |

The host records the purchase in `plugin_purchases` (unique per provider payment) and runs the plugin's `billing.onPurchaseCompleted` handler in the same transaction. If anything fails, the webhook returns `400`, nothing is recorded, and the provider retries.

### Purchase refunds (webhooks)

Full and partial refunds of a recorded purchase are handed back to the plugin so it can claw back what it granted:

| Provider | Event | Matched by |
|----------|-------|------------|
| Stripe | `charge.refunded` (cumulative `amount_refunded`) | Charge `payment_intent` = the purchase's checkout PaymentIntent |
| Paddle | `adjustment.created` / `adjustment.updated` (action `refund`, status `approved`) | Adjustment `transaction_id` |
| LemonSqueezy | `order_refunded` (cumulative `refunded_amount`, purchase `custom_data`) | Order ID |
| Polar | `order.refunded` (cumulative `refunded_amount` + `refunded_tax_amount`, purchase metadata) | Order ID |

The host records each refund once in `plugin_purchase_refunds` (unique per provider refund; for cumulative providers only the new part of the total is refunded), adds it to `plugin_purchases.refunded_amount`, and runs the plugin's `billing.onPurchaseRefunded` handler in the same transaction. A failing handler returns `400` and the provider retries; a plugin without a refund handler gets the refund recorded with nothing clawed back. Refund events that match no recorded purchase (for example a refunded subscription charge) are ignored. Chargebacks and disputes are not handled.

Enable these events on the provider webhook endpoint (Stripe: `charge.refunded`; Paddle: `adjustment.created`, `adjustment.updated`; LemonSqueezy: `order_refunded`; Polar: `order.paid`, `order.refunded`).

---

## Payment Provider Configuration

The application supports multiple payment providers. Only one provider is active at a time, configured via the `PAYMENT_PROVIDER` environment variable.

**Supported providers:** `stripe` (default), `paddle`, `lemonsqueezy`, `polar`

Polar discounts need an access token with the `discounts:write` scope.

The `provider` field on Products and Prices records identifies which provider owns that record. All four webhook endpoints remain active regardless of the selected provider to handle in-flight events during migration.

### Free Trials

Trials are optional and off by default: a price offers one only when an administrator sets its `trialDays` (admin page **Stripe**, or [Create Price](#create-price)). The setting is per price, because prices belong to one provider and only some providers can start a trial at checkout; a monthly price can then offer a trial that the yearly one does not.

| Provider | Trial from `trialDays` | How |
|----------|------------------------|-----|
| Stripe | Yes | `subscription_data.trial_period_days`, with `payment_method_collection: 'always'`: the card is collected at checkout and charged when the trial ends. Without a trial the checkout request is unchanged. |
| Polar | Yes | `trialInterval: 'day'` and `trialIntervalCount` on the checkout |
| Paddle | No | Trials are configured on the Paddle price; `trialDays` is refused (`TrialNotSupported`) |
| LemonSqueezy | No | Trials are configured on the LemonSqueezy variant; `trialDays` is refused (`TrialNotSupported`) |

A tenant gets one trial. The checkout webhook records the end of the trial on the subscription (`trial_ends_at`, Stripe and Polar), and the checkouts of a tenant that has such a subscription, past ones included, start without a trial. `GET /billing/subscription` reports it as `trialAvailable`. A trial configured at the provider itself (a Polar product, a Paddle price, a LemonSqueezy variant) is outside this rule, so prefer `trialDays` where it is supported.

The provider reports a subscription in trial as `trialing` (`on_trial` for LemonSqueezy). It gives access like an active one.

---

## Mail Provider Configuration

Sign-up verifications, password resets, workspace invitations and subscription notices are sent through one mail provider, configured via the `MAIL_PROVIDER` environment variable. Every mail comes from `MAIL_FROM_NAME <MAIL_FROM_ADDRESS>`; the address must be verified with the provider.

**Supported providers:** `resend` (default), `brevo`, `mailgun`, `postmark`, `sendgrid`, `ses`, `smtp`, `log`

| Provider | Sent with | Required variables | Optional variables |
|----------|-----------|--------------------|--------------------|
| `resend` | Resend SDK | `RESEND_API_KEY` | |
| `brevo` | `POST https://api.brevo.com/v3/smtp/email` | `BREVO_API_KEY` | |
| `mailgun` | `POST /v3/{domain}/messages` | `MAILGUN_API_KEY`, `MAILGUN_DOMAIN` | `MAILGUN_REGION`: `us` (default) or `eu`, the region the domain was created in |
| `postmark` | `POST https://api.postmarkapp.com/email` | `POSTMARK_SERVER_TOKEN` | `POSTMARK_MESSAGE_STREAM` (default `outbound`) |
| `sendgrid` | `POST https://api.sendgrid.com/v3/mail/send` | `SENDGRID_API_KEY` | |
| `ses` | SES API v2 `SendEmail`, signed with SigV4 | `SES_REGION`, `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY` | |
| `smtp` | Any SMTP server, through Nodemailer | `SMTP_HOST` | `SMTP_PORT` (default `587`), `SMTP_SECURE` (`true` for TLS from the start, port 465; otherwise STARTTLS when offered), `SMTP_USERNAME`, `SMTP_PASSWORD` |
| `log` | Nothing is sent: each mail is written to the server log, body redacted | | |

In production the API refuses to start when the selected provider is missing a required variable or `MAIL_FROM_ADDRESS` is not set, and names the missing variables. To run production without sending mail, set `MAIL_PROVIDER=log` explicitly: the API then starts with a warning. In development and test a provider without its variables also starts, and writes each mail to the console instead of sending it, with the body redacted. `MAIL_FROM_ADDRESS` must be an email address whenever it is set.

The SES access key needs the `ses:SendEmail` permission. Temporary credentials and IAM roles are not supported: use SMTP with SES SMTP credentials if you need them.

A send stops after 10 seconds. Mails to placeholder addresses (accounts created through OAuth without an email) are not sent.

### Contact list

The same provider, with the same keys, also keeps a contact list for the plugins granted `core:service:mail:contacts` (see [Mail Contacts](plugin-development.md#mail-contacts-tier-c-and-main-app-coreservicemailcontacts)). Its list setting chooses the list. Without it, or with a provider that has no list API, contacts are unavailable to the plugins; the API starts all the same. Each call stops after 10 seconds.

| Provider | List setting | Add / remove | Unsubscribe | Webhook notices read |
|----------|--------------|--------------|-------------|----------------------|
| `resend` | `RESEND_SEGMENT_ID` | [Contact](https://resend.com/docs/api-reference/contacts/create-contact) in the [segment](https://resend.com/docs/api-reference/contacts/add-contact-to-segment) | [`unsubscribed: true`](https://resend.com/docs/api-reference/contacts/update-contact): no broadcast | `email.bounced` (Permanent), `email.complained`, `contact.updated` (unsubscribed) |
| `brevo` | `BREVO_LIST_ID` (number) | [Contact](https://developers.brevo.com/reference/createcontact) on the list, [removed from it](https://developers.brevo.com/reference/removecontactfromlist) | `emailBlacklisted: true`: no campaign | Marketing and transactional `unsubscribe(d)`, `spam`, `hard_bounce` |
| `mailgun` | `MAILGUN_LIST_ADDRESS` | [Mailing list member](https://documentation.mailgun.com/docs/mailgun/api-reference/send/mailgun/mailing-lists), updated (created if new) / deleted | Member `subscribed: false`: no mail sent to the list | `unsubscribed`, `complained`, `failed` (permanent) |
| `sendgrid` | `SENDGRID_LIST_ID` and `SENDGRID_UNSUBSCRIBE_GROUP_ID` | [Marketing contact](https://www.twilio.com/docs/sendgrid/api-reference/contacts/add-or-update-a-contact) on the list, [removed from it](https://www.twilio.com/docs/sendgrid/api-reference/lists/remove-contacts-from-a-list) | [Suppression in the unsubscribe group](https://www.twilio.com/docs/sendgrid/api-reference/suppressions-suppressions/add-suppressions-to-a-suppression-group): no mail sent with that group | Event Webhook `unsubscribe`, `group_unsubscribe`, `spamreport`, `bounce` (not `blocked`) |
| `ses` | `SES_CONTACT_LIST_NAME` | [Contact](https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_CreateContact.html) of the contact list, [deleted](https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_DeleteContact.html) | [`UnsubscribeAll`](https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_UpdateContact.html): no mail sent with the list's subscription management | SNS notifications and event publishing: `Bounce` (Permanent), `Complaint`, `Subscription` (unsubscribe all) |
| `postmark` | none: no list API | | | `Bounce` (HardBounce), `SpamComplaint`, `SubscriptionChange` |
| `smtp` | none: no list API | | | none |
| `log` | none | Written to the server log | Written to the server log | none |

Unsubscribe keeps the address out even if it was not a contact yet. Adding an address never lifts an earlier unsubscribe, unless it was removed in between with Mailgun or SES: their `remove` deletes the member or contact, its unsubscribe with it. With SendGrid, the campaigns (Single Sends) of the list must use the unsubscribe group of `SENDGRID_UNSUBSCRIBE_GROUP_ID`: the group suppression keeps the address out of the mails sent with that group only, so the app's own mails still reach it. SendGrid adds contacts asynchronously: a `remove` right after an `add` can miss the contact.

The keys need more than sending: a Resend full access key (a sending access key can only send), the Mailgun account API key (a domain sending key can only send), a SendGrid key with the Marketing and Suppressions permissions, and an SES access key allowed `ses:CreateContact`, `ses:UpdateContact` and `ses:DeleteContact`. The Mailgun list is read on the host of `MAILGUN_REGION`. Webhooks are set up in the provider and received by the plugin, which authenticates them: core only reads the payload. A SendGrid `group_unsubscribe` counts only for the group of `SENDGRID_UNSUBSCRIBE_GROUP_ID`.

---

## Webhooks

These endpoints need no session and no CSRF token. An event that was already handled returns `200` with `"processed": false` and `"message": "Event already processed"`.

### Handle Stripe Webhook

Receives and processes Stripe webhook events. Uses signature verification for security.

```
POST /api/v1/webhooks/stripe
```

**Authentication:** Stripe signature verification (no user auth)

**Headers:**
- `stripe-signature`: Stripe webhook signature

Set the endpoint to API version `2025-03-31.basil` or later.

**Supported Events:**
- `checkout.session.completed` - Creates/updates subscription after successful checkout
- `customer.subscription.updated` - Handles subscription changes (plan changes, cancellation at the end of the period)
- `customer.subscription.deleted` - Ends the subscription
- `invoice.payment_failed` - Logs payment failures, optionally marks subscription as past_due
- `invoice.payment_succeeded` - Updates subscription expiration, sends confirmation
- `checkout.session.async_payment_succeeded` - Fulfils plugin purchases paid with async payment methods
- `charge.refunded` - Claws back refunded plugin purchases (other charges are ignored)

**Response:**
```json
{
  "data": { "received": true, "processed": true, "eventType": "checkout.session.completed" }
}
```

**Error Response (400):**
```json
{
  "error": "WebhookError",
  "message": "Webhook processing failed"
}
```

The other `400` errors are `InvalidPayload` (empty body) and `InvalidSignature` (signature header missing). A body over 1 MiB returns `413` `PayloadTooLarge`.

### Handle Paddle Webhook

Receives and processes Paddle webhook events.

```
POST /api/v1/webhooks/paddle
```

**Authentication:** Paddle signature verification (no user auth)

**Headers:**
- `paddle-signature`: Paddle webhook signature (`ts=TIMESTAMP;h1=HMAC_SHA256`)

**Supported Events:**
- `transaction.completed` - Creates subscription after successful checkout
- `subscription.updated` - Handles subscription changes, including a cancellation or pause scheduled for the end of the period, and its removal. See [paused subscriptions](#paused-subscriptions)
- `subscription.canceled` - Handles subscription cancellation
- `transaction.payment_failed` - Logs payment failures
- `adjustment.created` / `adjustment.updated` - Claws back approved refunds of plugin purchases

**Response:** Same format as Stripe webhook.

### Handle LemonSqueezy Webhook

Receives and processes LemonSqueezy webhook events.

```
POST /api/v1/webhooks/lemonsqueezy
```

**Authentication:** LemonSqueezy signature verification (no user auth)

**Headers:**
- `x-signature`: HMAC-SHA256 hex digest of the raw body

**Supported Events:**
- `subscription_created` - Creates subscription after successful checkout
- `order_created` - Fulfils plugin purchases (subscription orders are ignored)
- `subscription_updated` - Handles subscription changes. See [paused subscriptions](#paused-subscriptions)
- `subscription_cancelled` - Schedules the end of the subscription
- `subscription_resumed` - Reverts a scheduled end
- `subscription_expired` - Ends the subscription
- `subscription_payment_failed` - Logs payment failures
- `subscription_payment_success` - Updates subscription expiration
- `order_refunded` - Claws back plugin purchase refunds (other refunded orders are ignored)

**Response:** Same format as Stripe webhook.

### Paused Subscriptions

A subscription that Paddle or LemonSqueezy reports as `paused` gives no access, and gives it again when the provider resumes it. A LemonSqueezy pause in `free` mode only stops the payments: the tenant keeps its access.

The provider can bill a paused subscription again, so it is cancelled there when the tenant buys another plan or deletes the workspace.

### Replaced Subscriptions

A subscription ends in the application as soon as another plan replaces it. Buying the other plan also cancels it at the provider; a tier [assigned by an administrator](#update-tenant-tier) does not. Until the provider confirms the cancellation, the next purchase and the deletion of the workspace cancel it there (again).

When a replaced subscription is reported as active and renewing, it gives no access while another paid plan is active, and the API logs the error `A replaced subscription is still billed: cancel it at the payment provider`.

### Handle Polar Webhook

Receives and processes Polar webhook events.

```
POST /api/v1/webhooks/polar
```

**Authentication:** Polar/Standard Webhooks signature verification (no user auth)

**Headers:**
- `webhook-signature`: Standard Webhooks signature (`v1,BASE64_HMAC`)
- `webhook-id`, `webhook-timestamp`: part of the signed content

**Supported Events:**
- `checkout.updated` (status: succeeded) - Creates subscription after successful checkout
- `subscription.updated` / `subscription.active` - Handles subscription changes
- `subscription.canceled` - Schedules the end of the subscription
- `subscription.uncanceled` - Reverts a scheduled end
- `subscription.revoked` - Ends the subscription
- `order.created` - Fulfils plugin purchases that are already paid
- `order.paid` - Updates subscription expiration on payment success; fulfils plugin purchases
- `order.refunded` - Claws back plugin purchase refunds

**Response:** Same format as Stripe webhook.

---

## Users

### Get Own Profile

```
GET /api/v1/users/me
```

**Authentication:** Required

**Response:**
```json
{
  "data": {
    "id": 1,
    "email": "user@example.com",
    "fullName": "John Doe",
    "role": "user",
    "avatarUrl": null,
    "emailVerified": true,
    "mfaEnabled": false,
    "currentTenantId": 1,
    "createdAt": "2024-01-01T00:00:00.000Z",
    "updatedAt": "2024-01-01T00:00:00.000Z"
  }
}
```

### Get User

```
GET /api/v1/users/:id
```

**Authentication:** Required (own id only)

**Response:** same as [Get Own Profile](#get-own-profile).

**Errors:** `403` `Forbidden` - The id is not the caller's own

---

## Tenants

User-facing endpoints for managing tenants. Tenant, member and invitation ids are numeric; any other value returns `404` `NotFound`.

Users who are not a member of the tenant get `403` `Forbidden`. Members whose role does not allow the action get `403` `RbacDenied`, with the refused actions in `deniedActions`.

### List User's Tenants

```
GET /api/v1/tenants
```

**Authentication:** Required

**Response:**
```json
{
  "data": [
    {
      "id": 1,
      "name": "Personal Workspace",
      "slug": "personal-1",
      "type": "personal",
      "role": "owner",
      "isCurrentTenant": true,
      "createdAt": "2024-01-01T00:00:00.000Z"
    },
    {
      "id": 2,
      "name": "Acme Corp",
      "slug": "acme-corp",
      "type": "team",
      "role": "member",
      "isCurrentTenant": false,
      "createdAt": "2024-01-01T00:00:00.000Z"
    }
  ]
}
```

### Create Tenant

The tenant becomes the current tenant of the user.

```
POST /api/v1/tenants
```

**Authentication:** Required

**Request Body:**
```json
{
  "name": "My Team"                // 1 to 100 characters
}
```

**Response (201):**
```json
{
  "data": {
    "id": 3,
    "name": "My Team",
    "slug": "my-team",
    "ownerId": 1,
    "createdAt": "2024-01-01T00:00:00.000Z"
  },
  "message": "..."
}
```

### Get Tenant

```
GET /api/v1/tenants/:id
```

**Authentication:** Required (must be member)

**Response:**
```json
{
  "data": {
    "id": 2,
    "name": "Acme Corp",
    "slug": "acme-corp",
    "ownerId": 5,
    "maxMembers": null,
    "quotas": {
      "members": { "limit": 20, "used": 2, "remaining": 18, "exceeded": false },
      "pendingInvitations": { "limit": 25, "used": 0, "remaining": 25, "exceeded": false },
      "authTokensPerTenant": { "limit": 500, "used": 0, "remaining": 500, "exceeded": false },
      "authTokensPerUser": { "limit": 100, "used": 0, "remaining": 100, "exceeded": false }
    },
    "members": [
      {
        "id": 1,
        "userId": 5,
        "role": "owner",
        "user": { "id": 5, "email": "owner@example.com", "fullName": "Jane Doe", "avatarUrl": null },
        "createdAt": "2024-01-01T00:00:00.000Z"
      }
    ],
    "createdAt": "2024-01-01T00:00:00.000Z",
    "updatedAt": "2024-01-01T00:00:00.000Z"
  }
}
```

`limit` and `remaining` are `null` for a quota without a limit.

### Update Tenant

```
PUT /api/v1/tenants/:id
```

**Authentication:** Required (must be admin)

**Request Body:**
```json
{
  "name": "New Name"
}
```

**Response:** `data` with `id`, `name`, `slug` and `updatedAt`, and a `message`.

### Switch to Tenant

Switch the current user's active tenant.

```
POST /api/v1/tenants/:id/switch
```

**Authentication:** Required (must be member)

**Response:**
```json
{
  "data": {
    "currentTenantId": 2,
    "tenant": { "id": 2, "name": "Acme Corp", "slug": "acme-corp" }
  },
  "message": "Switched to tenant successfully"
}
```

### Add Member (Removed)

```
POST /api/v1/tenants/:id/members
```

**Authentication:** Required (must be admin)

Always returns `410` `InvitationRequired`: people join through [an invitation](#send-invitation) that they accept. Callers without the permission get `403`.

### Update Member Role

```
PUT /api/v1/tenants/:id/members/:userId/role
```

**Authentication:** Required (must be owner)

**Request Body:**
```json
{
  "role": "viewer"
}
```

`role` is `admin`, `member` or `viewer`.

**Response:** `data` with `userId`, `previousRole` and `role`, and a `message`.

**Errors:**
- `400` `ValidationError` - The caller's own role, or the role of the owner
- `404` `NotFound` - Not a member of the tenant

### Remove Member

```
DELETE /api/v1/tenants/:id/members/:userId
```

**Authentication:** Required (must be admin)

**Response:** `200` with a `message`.

**Errors:** `400` `ValidationError` (the owner cannot be removed), `404` `NotFound` (not a member of the tenant)

### Get Tenant Quotas

```
GET /api/v1/tenants/:id/quotas
```

**Authentication:** Required (must be tenant member)

**Response:** `data` with `tenantId`, `maxMembers`, `quotaOverrides` and `quotas`, the last one as in [Get Tenant](#get-tenant).

### Update Tenant Quotas

```
PUT /api/v1/tenants/:id/quotas
```

**Authentication:** Required

Always returns `403` `Forbidden`: the limits come from the plan. A platform admin can change them with `PUT /api/v1/admin/tenants/:id/quotas`.

### Leave Tenant

```
POST /api/v1/tenants/:id/leave
```

**Authentication:** Required (must be member, cannot leave if owner)

**Response:** `200` with a `message`.

**Errors:** `404` `NotFound` (not a member), `400` `ValidationError` (the owner cannot leave)

### Delete Tenant

```
DELETE /api/v1/tenants/:id
```

**Authentication:** Required (must be owner)

Cancels the active subscription, [paused ones](#paused-subscriptions) and [replaced ones](#replaced-subscriptions) that are still billed, at the payment provider first.

**Errors:**
- `403` `Forbidden` - Not a member of the tenant
- `403` `RbacDenied` - Not the owner of the tenant
- `404` `NotFound` - The tenant does not exist
- `409` `SubscriptionCancellationFailed` - The provider refused to cancel one of them; the tenant was not deleted. Try again, or cancel it in the billing portal first

### Send Invitation

```
POST /api/v1/tenants/:id/invitations
```

**Authentication:** Required (must be admin)

**Request Body:**
```json
{
  "email": "invitee@example.com",
  "role": "viewer"
}
```

**Response (201):**
```json
{
  "data": {
    "id": 7,
    "email": "invitee@example.com",
    "role": "viewer",
    "status": "pending",
    "expiresAt": "2025-01-08T00:00:00.000Z",
    "invitationLink": "https://app.example.com/tenant/invite?token=..."
  },
  "message": "Invitation sent successfully"
}
```

`role` is `admin`, `member` (default) or `viewer`. The invitation expires after 7 days.

The email is stored in its canonical form, so it can differ from the submitted spelling.

`invitationLink` is returned only here. The token is stored hashed and cannot be shown again.

**Errors:**
- `403` `Forbidden` - The tenant has no paid subscription
- `400` `LimitReached` - The tenant has no room for another member or pending invitation
- `400` `ValidationError` - The person is already a member or already invited

### List Invitations

```
GET /api/v1/tenants/:id/invitations
```

**Authentication:** Required (must be admin)

**Response:** invitations of every status, newest first.
```json
{
  "data": [
    {
      "id": 7,
      "email": "invitee@example.com",
      "role": "viewer",
      "status": "pending",
      "expiresAt": "2025-01-08T00:00:00.000Z",
      "isExpired": false,
      "invitedBy": { "id": 1, "email": "owner@example.com", "fullName": "Jane Doe" },
      "createdAt": "2025-01-01T00:00:00.000Z"
    }
  ]
}
```

The fields of `invitedBy` are `null` when the account of the inviter no longer exists.

### Cancel Invitation

```
DELETE /api/v1/tenants/:id/invitations/:invitationId
```

**Authentication:** Required (must be admin)

**Response:** `200` with a `message`.

**Errors:** `404` `NotFound`

### Get Invitation by Token (Public)

```
GET /api/v1/invitations/:token
```

**Authentication:** Not required

**Response:**
```json
{
  "data": {
    "id": 7,
    "email": "invitee@example.com",
    "role": "viewer",
    "tenant": { "id": 2, "name": "Acme Corp", "slug": "acme-corp" },
    "invitedBy": { "id": 1, "email": "owner@example.com", "fullName": "Jane Doe" },
    "expiresAt": "2025-01-08T00:00:00.000Z"
  }
}
```

The fields of `invitedBy` are `null` when the account of the inviter no longer exists.

**Errors:** `404` `NotFound`, `400` `InvalidInvitation` (expired or already used)

### Accept Invitation

```
POST /api/v1/invitations/:token/accept
```

**Authentication:** Required

The tenant becomes the current tenant of the user.

**Response:** `data` with `tenantId`, `tenantName` and `role`, and a `message`.

**Errors:**
- `404` `NotFound` - Unknown token
- `403` `Forbidden` - The invitation was sent to another email address
- `400` `InvalidInvitation` - Expired or already used
- `400` `AlreadyMember` - The invitation is used up
- `400` `LimitReached` - The tenant has no room for another member

### Decline Invitation

```
POST /api/v1/invitations/:token/decline
```

**Authentication:** Required

**Response:** `200` with a `message`. An expired invitation can still be declined.

**Errors:** `404` `NotFound`, `403` `Forbidden` (other email address), `400` `InvalidInvitation` (already used)

---

## Auth Tokens

Tokens that give access to a plugin on behalf of a tenant. The plugin declares the kinds and scopes that exist. Owners and admins of the tenant see and revoke every token, other members their own.

**Errors** of every endpoint: `400` `ValidationError` (`pluginId` missing, unknown `kind`, or a plugin without tokens), `404` `NotFound` (plugin not registered)

### List Auth Tokens

```
GET /api/v1/auth-tokens?pluginId=my-plugin
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Query Parameters:**
- `pluginId` (required): Plugin that owns the tokens
- `kind` (optional): Only the tokens of this kind

**Response:**
```json
{
  "data": [
    {
      "id": "3f0c2f0e-6c1b-4a55-9d53-0b7f3b1f7c11",
      "kind": "integration",
      "name": "CI",
      "scopes": ["items:read"],
      "metadata": null,
      "lastUsedAt": null,
      "expiresAt": null,
      "createdAt": "2024-01-01T00:00:00.000Z"
    }
  ]
}
```

### Create Auth Token

```
POST /api/v1/auth-tokens
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Request Body:**
```json
{
  "pluginId": "my-plugin",
  "kind": "integration",
  "name": "CI",                              // 1 to 255 characters
  "scopes": ["items:read"],                  // At least one
  "expiresAt": "2027-01-01T00:00:00.000Z"    // Optional: in the future
}
```

**Response (201):** `{ "data": { "token": { ... }, "tokenValue": "..." } }`, where `token` is the token as in the list. `tokenValue` (`<tenantId>.<secret>`) is returned only here: it is stored hashed and cannot be shown again.

**Errors:**
- `400` `ValidationError` - Also for an unknown scope or an invalid expiration, or a kind with `issuer: "oauth"`, whose tokens only OAuth sign-in issues (see [Plugin: MCP server](#plugin-mcp-server))
- `400` `LimitReached` - The token limit of the tenant or of the user is reached
- `403` `PolicyViolation` - An installed policy refuses the token; `errors` lists each `rule` and `message`

### Revoke Auth Token

```
DELETE /api/v1/auth-tokens/:id?pluginId=my-plugin&kind=integration
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Query Parameters:** `pluginId` (required) and `kind` (optional), as for the list.

**Response:** `{ "data": { "id": "..." }, "message": "Token revoked" }`

**Errors:** `404` `NotFound` - Unknown token, or the token of another member

---

## Notifications

In-app notifications of the signed-in user in one tenant.

### List Notifications

```
GET /api/v1/notifications
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Query Parameters:**
- `unreadOnly`: `true` or `1` for unread notifications only
- `limit`: 1 to 100 (default: 50)
- `beforeId`: Only notifications older than this id, to get the next page

**Response:** newest first.
```json
{
  "data": [
    {
      "id": 1,
      "tenantId": 1,
      "recipientId": 1,
      "pluginId": "my-plugin",
      "type": "item.shared",
      "title": "An item was shared with you",
      "body": null,
      "url": null,
      "meta": null,
      "readAt": null,
      "createdAt": "2024-01-01T00:00:00.000Z",
      "updatedAt": "2024-01-01T00:00:00.000Z"
    }
  ]
}
```

**Errors:** `400` `ValidationError` - Invalid query parameter

### Get Unread Count

```
GET /api/v1/notifications/unread-count
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Response:** `{ "data": { "unreadCount": 3 } }`

### Mark All Notifications as Read

```
POST /api/v1/notifications/read-all
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Response:** `{ "data": { "updatedCount": 3 } }` with a `message`.

### Get Notification

```
GET /api/v1/notifications/:id
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Response:** the notification as in the list.

**Errors:** `400` `ValidationError` (invalid id), `404` `NotFound`

### Mark Notification as Read

```
POST /api/v1/notifications/:id/read
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Response:** the notification, with a `message`.

**Errors:** `400` `ValidationError` (invalid id), `404` `NotFound`

---

## Navigation

### Get Navigation Model

Get the composed navigation model for the authenticated user. This endpoint is the single source of truth for navigation composition, running the full pipeline including hooks registered by plugins.

```
GET /api/v1/navigation/model
```

**Authentication:** Required

**Response:**
```json
{
  "data": {
    "nav": {
      "main": [
        {
          "id": "core.main",
          "label": "Main",
          "order": 100,
          "items": [
            {
              "id": "core.dashboard",
              "label": "Dashboard",
              "href": "/dashboard",
              "icon": "Home",
              "order": 100
            }
          ]
        }
      ],
      "admin": [],
      "userMenu": [
        {
          "id": "core.account",
          "label": "Account",
          "order": 9000,
          "items": [
            {
              "id": "core.logout",
              "label": "Log out",
              "href": "#",
              "icon": "LogOut",
              "order": 9999,
              "onClick": "logout"
            }
          ]
        }
      ]
    },
    "designId": "main-app",
    "isSafeMode": false
  }
}
```

In safe mode, `isSafeMode` is `true` and `designId` is `null`.

**Error Response (503 - Design Not Registered):**
```json
{
  "error": "DesignNotRegistered",
  "message": "No design registered. Plugin system may not be fully initialized."
}
```

**Error Response (500 - Navigation Build Failed):**
```json
{
  "error": "NavigationBuildFailed",
  "message": "Navigation model could not be built. Please contact support if this persists."
}
```

---

## Dashboard

### Get User Stats

Get statistics for the current user's dashboard.

```
GET /api/v1/dashboard/stats
```

**Authentication:** Required

**Response:**
```json
{
  "data": {
    "accountAgeDays": 120,
    "totalLogins": 42,
    "lastLoginAt": "2025-01-01T00:00:00.000Z",
    "emailVerified": true,
    "mfaEnabled": false,
    "subscriptionTier": "pro",
    "subscriptionExpiresAt": "2025-02-01T00:00:00.000Z",
    "connectedOAuthAccounts": 1,
    "recentActivity": [
      {
        "method": "password",
        "success": true,
        "ipAddress": "203.0.113.10",
        "createdAt": "2025-01-01T00:00:00.000Z"
      }
    ]
  }
}
```

---

## Admin - Stats

### Get Admin Stats

Get system-wide statistics for admin dashboard.

```
GET /api/v1/admin/stats
```

**Authentication:** Required (Admin)

**Response:**
```json
{
  "data": {
    "totalUsers": 150,
    "verifiedUsers": 120,
    "mfaEnabledUsers": 30,
    "newUsersThisMonth": 12,
    "activeUsersThisWeek": 64,
    "usersByRole": [
      { "role": "user", "count": 148 },
      { "role": "admin", "count": 2 }
    ]
  }
}
```

`newUsersThisMonth` covers the last 30 days and `activeUsersThisWeek` the last 7 days.

---

## Plugins

Plugin management endpoints for enabling/disabling plugins per tenant.

### Plugin Route Namespacing

Per spec §5.2, all plugin routes (including main-app plugins) are namespaced under:

```
/api/v1/apps/{pluginId}/...
```

For example, a notes plugin can register `/api/v1/apps/notes/notes`.

### List Available Plugins

```
GET /api/v1/plugins
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Response:**
```json
{
  "data": [
    {
      "pluginId": "notes",
      "displayName": "Notes",
      "description": "A note-taking plugin",
      "version": "1.0.0",
      "tier": "B",
      "status": "active"
    }
  ]
}
```

### Get Plugin Status

```
GET /api/v1/plugins/:pluginId/status
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Response:**
```json
{
  "data": {
    "pluginId": "notes",
    "enabled": true,
    "managedByPlan": false,
    "version": "1.0.0",
    "installedAt": "2024-01-15T10:30:00Z",
    "config": {}
  }
}
```

`config` is returned only to an owner or admin, with its secret values redacted. `managedByPlan` is true when a subscription tier includes the plugin: the tier of the workspace then decides `enabled`, and the plugin cannot be enabled or disabled by hand (see [Admin - Subscription Tiers](#admin---subscription-tiers)). Do not offer an enable button for it.

**Errors:** `404` `PluginNotFound`

### Enable Plugin

```
POST /api/v1/plugins/:pluginId/enable
```

**Authentication:** Required (owner or admin role)
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Response:**
```json
{
  "data": {
    "pluginId": "notes",
    "enabled": true,
    "message": "Plugin \"notes\" enabled successfully"
  }
}
```

**Errors:** `403` `Forbidden` (other roles), `404` `PluginNotFound`, `400` `PluginNotActive`, `409` `PluginManagedByPlan` (a subscription tier includes the plugin: the tier of the workspace decides)

### Disable Plugin

```
POST /api/v1/plugins/:pluginId/disable
```

**Authentication:** Required (owner or admin role)
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Response:**
```json
{
  "data": {
    "pluginId": "notes",
    "enabled": false,
    "message": "Plugin \"notes\" disabled successfully"
  }
}
```

**Errors:** `403` `Forbidden` (other roles), `404` `PluginNotFound`, `409` `PluginManagedByPlan`

### Update Plugin Config

```
PUT /api/v1/plugins/:pluginId/config
```

**Authentication:** Required (owner or admin role)
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Request Body:**
```json
{
  "setting1": "value1",
  "setting2": true
}
```

**Response:**
```json
{
  "data": {
    "pluginId": "notes",
    "config": {
      "setting1": "value1",
      "setting2": true
    },
    "message": "Plugin config updated successfully"
  }
}
```

Secret values are returned as `[REDACTED]`. Sending `[REDACTED]` back keeps the stored value; it returns `422` when no value is stored for that key.

A plugin that the tier of the workspace includes gets its config row on the first update, without being enabled first.

**Errors:** `403` `Forbidden` (other roles), `404` `PluginNotInstalled` (never enabled, and not included in the tier of the workspace), `422` `ValidationError` (also for a config over 64 KB)

---

## Plugin: Notes (Example)

The Notes plugin demonstrates a Tier B plugin with CRUD operations and a one-off purchase (the `notes-credits-100` demo credit pack, sold through the host billing service).

**Base URL:** `/api/v1/apps/notes`

**Note:** This plugin requires the tenant to have it enabled first via `POST /api/v1/plugins/notes/enable`.

Every role can read notes. Owners, admins and members can create and update them; owners and admins can delete them.

**Errors:** `404` for a note id that is not a positive integer, `404` `NoteNotFound`, `403` `AuthzDenied` (role), `403` `PluginDisabled` (not enabled for the tenant), `503` `PluginNotActive` or `PluginQuarantined`, `422` `ValidationError` for invalid input.

### List Notes

```
GET /api/v1/apps/notes/notes
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Query Parameters:**
- `page`: Page number (default: 1)
- `limit`: Notes per page (default: 50; values above 100 are lowered to 100)

**Response:** newest first. `content` is limited to the first 300 characters: get the note to read it in full.
```json
{
  "data": [
    {
      "id": 1,
      "title": "My Note",
      "content": "Note content here",
      "createdAt": "2024-01-01T00:00:00.000Z",
      "updatedAt": "2024-01-01T00:00:00.000Z"
    }
  ],
  "meta": { "total": 1, "perPage": 50, "currentPage": 1, "lastPage": 1 }
}
```

### Get Note

```
GET /api/v1/apps/notes/notes/:id
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Response:** the note, with its full `content`.

### Create Note

```
POST /api/v1/apps/notes/notes
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Request Body:**
```json
{
  "title": "My Note",
  "content": "Note content here"
}
```

`title` is required (1 to 255 characters). `content` is optional (up to 50,000 characters).

**Response (201):** the note.

### Update Note

```
PUT /api/v1/apps/notes/notes/:id
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Request Body:**
```json
{
  "title": "Updated Title",
  "content": "Updated content"
}
```

Same limits as creation; both fields are optional. `"content": null` clears the content.

**Response:** the note.

### Delete Note

```
DELETE /api/v1/apps/notes/notes/:id
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Response:** `204` without a body.

### Get Credit Balance

Returns the tenant credit balance and the credit packs on sale for the configured payment provider.

```
GET /api/v1/apps/notes/credits
```

**Authentication:** Required (any tenant role)
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Response (200):**
```json
{
  "data": {
    "balance": 100,
    "packs": [
      {
        "sku": "notes-credits-100",
        "displayName": "100 note credits",
        "description": "Demo one-off purchase: adds 100 credits to the workspace balance",
        "currency": "usd",
        "unitAmount": 500
      }
    ]
  }
}
```

### Buy a Credit Pack

Starts a provider checkout for a credit pack. Paying it credits the pack to the tenant balance (payment webhook); refunding it takes back the refunded share (refund webhook, never below zero).

```
POST /api/v1/apps/notes/credits/checkout
```

**Authentication:** Required (billing-manage permission)
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Request Body:**
```json
{
  "sku": "notes-credits-100",
  "successUrl": "https://app.example.com/apps/notes?paid=1",
  "cancelUrl": "https://app.example.com/apps/notes"
}
```

**Response (201):**
```json
{ "data": { "sessionId": "cs_...", "url": "https://checkout.stripe.com/..." } }
```

**Errors:**
- `422` `ValidationError` - `sku`, `successUrl` or `cancelUrl` missing
- `400` `E_INVALID_RETURN_URL` - Return URL not on the app origin
- `403` `E_BILLING_FORBIDDEN` - Caller cannot manage billing
- `404` `E_PURCHASABLE_UNKNOWN` - SKU not sold by the plugin
- `409` `E_PURCHASABLE_UNAVAILABLE` - No active price for the configured provider

---

## Plugin: MCP server

Lets AI assistants (Claude, ChatGPT and other MCP clients) use the tools the main app declares, after the user signs in with OAuth 2.1. The plugin is off until the main app declares an auth token kind with `issuer: "oauth"` and `APP_URL` is set: see [the MCP guide](./mcp.md).

**Base URL:** `/api/v1/apps/mcp`

While the server is not configured (no `APP_URL`, or no valid tool catalogue), the well-known documents answer `404`, the OAuth endpoints `503` `temporarily_unavailable`, and the MCP endpoint `503` `McpUnavailable`. The API logs say why at startup.

The OAuth endpoints answer errors as RFC 6749 describes: `{ "error": "invalid_request", "error_description": "..." }`.

### Discovery

```
GET /.well-known/oauth-protected-resource
GET /.well-known/oauth-protected-resource/api/v1/apps/mcp/mcp
GET /.well-known/oauth-authorization-server
```

**Authentication:** None. These are at the site root, outside `/api/v1`.

The protected resource metadata (RFC 9728) gives `resource` (the MCP endpoint URL), `authorization_servers`, `scopes_supported` (the scopes of the kind), `bearer_methods_supported` and `resource_name`. The authorization server metadata (RFC 8414) gives the issuer (the origin of `APP_URL`), the endpoints below, `code_challenge_methods_supported: ["S256"]`, `token_endpoint_auth_methods_supported: ["none"]`, `authorization_response_iss_parameter_supported` and `client_id_metadata_document_supported`.

**Errors:** `404` for any other path below these names.

### Register a Client

```
POST /api/v1/apps/mcp/public/oauth/register
```

**Authentication:** None (RFC 7591 dynamic registration)

**Request Body:**
```json
{
  "client_name": "My Assistant",                         // Optional
  "client_uri": "https://assistant.example.com",         // Optional
  "redirect_uris": ["https://assistant.example.com/cb"]  // 1 to 10
}
```

A redirect URI uses `https`, `http` on a loopback address (any port matches later), or a private-use scheme such as `com.example.app:/cb`. Every client is public: `token_endpoint_auth_method` is always `none`.

**Response (201):** the client, with `client_id`, `client_id_issued_at`, `client_name`, `redirect_uris`, `grant_types`, `response_types` and `token_endpoint_auth_method`.

A client can also skip registration and use the HTTPS URL of its client metadata document as `client_id`.

**Errors:**
- `400` `invalid_redirect_uri` or `invalid_client_metadata`
- `429` `invalid_request` - 10 registrations per hour per IPv4 address, or per IPv6 /64

### Authorize

```
GET /api/v1/apps/mcp/public/oauth/authorize?response_type=code&client_id=...&redirect_uri=...&code_challenge=...&code_challenge_method=S256&state=...&scope=...&resource=...
```

**Authentication:** None. The browser of the user opens it.

Always redirects to the connect page of the web app with the same parameters, invalid requests included: it never redirects to the client, since a client metadata document can list any redirect URI. The connect page shows the error, and for a known client and redirect URI a link back to the client with `error`, `state` and `iss`. `scope` is optional: unknown scopes are ignored, and without a known one the connect page offers every scope of the kind. `resource`, when present, must be the MCP endpoint URL.

### Check an Authorization Request

```
GET /api/v1/apps/mcp/public/oauth/authorize/check?<the parameters of Authorize>
```

**Authentication:** None. The connect page calls it.

**Response:**
```json
{
  "data": {
    "client": {
      "clientId": "...",
      "clientName": "My Assistant",
      "clientUri": "https://assistant.example.com",
      "metadataHost": null,
      "redirectOrigin": "https://assistant.example.com",
      "redirectScheme": "https"
    },
    "kind": { "title": "AI assistant", "description": "..." },
    "scopes": [
      { "id": "notes:read", "label": "Read notes", "description": null, "required": false, "defaultChecked": true }
    ]
  }
}
```

`clientName` is chosen by the client. `metadataHost` is the host of the `client_id` of a client metadata document, and `null` for a registered client. `redirectOrigin` is `null` when the redirect URI uses the private-use scheme of a native app (`cursor://...`): show `redirectScheme` instead.

**Errors:** `400` with the OAuth error; `redirectTo` is added when the error can be sent back to the client.

### Approve or Deny

```
POST /api/v1/apps/mcp/oauth/approve
```

**Authentication:** Required, signed in (an auth token is refused with `403`)
**Headers:**
- `X-Tenant-ID`: The workspace the assistant gets access to

**Request Body:** the parameters of Authorize, plus:
```json
{
  "approved": true,
  "scopes": ["notes:read"]   // Chosen among those offered; required scopes are always added
}
```

**Response:** `{ "data": { "redirectTo": "https://assistant.example.com/cb?code=...&state=...&iss=..." } }`. With `"approved": false`, `redirectTo` carries `error=access_denied` instead of a code. The code is valid for 5 minutes, once.

**Errors:**
- `400` - Invalid authorization request, as for Check
- `422` `ValidationError` - A scope that was not offered, or no scope at all

### Token

```
POST /api/v1/apps/mcp/public/oauth/token
```

**Authentication:** None (public clients)

**Request Body** (JSON or `application/x-www-form-urlencoded`):
- Authorization code: `grant_type=authorization_code`, `code`, `client_id`, `redirect_uri`, `code_verifier`, and `resource` if the authorization request had one
- Refresh: `grant_type=refresh_token`, `refresh_token`, `client_id`, and optionally `scope` to narrow the scopes of the new access token

**Response:**
```json
{
  "access_token": "12.…",
  "token_type": "Bearer",
  "expires_in": 3600,
  "refresh_token": "12.…",
  "scope": "notes:read"
}
```

The access token lasts 1 hour. The refresh token lasts 30 days and is replaced at each use; the previous access token is revoked. A grant unused for 90 days expires. Using a code or a refresh token twice revokes the whole grant.

**Errors:**
- `400` `invalid_request` - A required parameter is missing
- `400` `invalid_grant` - Unknown, expired or used code or refresh token, wrong client, redirect URI or PKCE verifier, or the user no longer has access
- `400` `invalid_scope` - `scope` asks for more than the grant has
- `400` `invalid_target` - `resource` differs from the authorization request
- `400` `unsupported_grant_type`

### Revoke

```
POST /api/v1/apps/mcp/public/oauth/revoke
```

**Authentication:** None (RFC 7009)

**Request Body:** `token` (an access or refresh token) and `client_id`.

**Response:** `200` with an empty body, whether the token was found or not. Revoking either token revokes the whole grant.

**Errors:** `400` `invalid_request` - `token` or `client_id` missing

### List Connected Assistants

```
GET /api/v1/apps/mcp/grants
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Response:** the active grants of the signed-in user in the workspace.
```json
{
  "data": [
    {
      "id": 1,
      "clientId": "...",
      "clientName": "My Assistant",
      "scopes": ["notes:read"],
      "createdAt": "2026-01-01T00:00:00.000Z",
      "lastUsedAt": "2026-01-02T00:00:00.000Z"
    }
  ]
}
```

### Disconnect an Assistant

```
DELETE /api/v1/apps/mcp/grants/:id
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Response:** `204` without a body. The grant and its tokens are revoked.

**Errors:** `404` `NotFound` - Unknown grant, or the grant of another user

### MCP Endpoint

```
POST /api/v1/apps/mcp/mcp
```

**Authentication:** `Authorization: Bearer <access token>`, issued by the token endpoint for this endpoint

MCP Streamable HTTP, stateless, with JSON answers: one JSON-RPC message per request, no session. `tools/list` returns only the tools the scopes of the token allow; `tools/call` runs the tool as the user who approved, in their workspace.

`GET` and `DELETE` answer `405` with `Allow: POST`.

**Errors:**
- `401` `Unauthorized` - Missing, invalid or expired token, or a token for another resource. `WWW-Authenticate: Bearer resource_metadata="<protected resource metadata URL>"` tells the client where to start signing in.
- `400` - A JSON-RPC batch
- `503` `McpUnavailable` - The server is not configured

---

## Plugin: Lead capture

Collects emails on public pages. Stores nothing until `LEAD_CAPTURE_SOURCES` lists a source and `APP_URL` is set: see [the lead capture guide](./lead-capture.md) for the settings, the `lead-capture:lead.captured` and `lead-capture:lead.unsubscribed` events, the webhook and the inbound unsubscribe webhook of an email tool.

**Base URL:** `/api/v1/apps/lead-capture`

### Submit a Lead

```
POST /api/v1/apps/lead-capture/public/leads
```

**Authentication:** None. No CSRF token.

**Request Body:**
```json
{
  "email": "jane@example.com",
  "source": "calculator",        // One of LEAD_CAPTURE_SOURCES
  "notice": "newsletter-v1",     // Id of the notice shown; one of LEAD_CAPTURE_NOTICES when set
  "payload": { "hours": 3 },     // Optional JSON object, at most 4 KB
  "website": ""                  // Honeypot: leave empty
}
```

**Response (202):** no body, whatever was sent. A new email for the source creates a lead; the same email again updates its `last_seen_at`, notice and payload (kept when none is sent); a person who unsubscribed stays unsubscribed, from every source. Submissions with a filled honeypot, an unknown source or notice, an invalid email or payload (NUL characters included), or over the rate limit of the address (`LEAD_CAPTURE_RATE_LIMIT` per hour) are dropped.

### Unsubscribe

```
GET /api/v1/apps/lead-capture/public/unsubscribe?token=...
```

**Authentication:** None. The link of the `unsubscribeUrl` of the event.

**Response (200):** an HTML page with a button that posts to the same URL. Changes nothing, since mail scanners open every link; says the person is unsubscribed when they already are.

**Errors:** `400` and an HTML error page for an invalid or tampered token.

```
POST /api/v1/apps/lead-capture/public/unsubscribe?token=...
```

**Authentication:** None, and no CSRF token. The token stays in the query string.

**Request:** the form of the page (any form body), or the RFC 8058 one-click body `List-Unsubscribe=One-Click` (`application/x-www-form-urlencoded`) that mail clients send for the `List-Unsubscribe-Post` header.

**Response (200):** the person is unsubscribed: every lead of the email, whatever the source. An HTML confirmation page, or no body for a one-click request. The first unsubscribe of the person dispatches `lead-capture:lead.unsubscribed`; a repeat changes nothing and dispatches nothing.

**Errors:** `400` for an invalid or tampered token, with an HTML error page unless one-click.

### Inbound Unsubscribe (Email Tool Webhook)

```
POST /api/v1/apps/lead-capture/public/inbound/unsubscribe
```

**Authentication:** `Authorization: Bearer <LEAD_CAPTURE_INBOUND_TOKEN>`, or `?token=<LEAD_CAPTURE_INBOUND_TOKEN>` for tools that only take a URL. No session and no CSRF token. The route answers `404` until `LEAD_CAPTURE_INBOUND_TOKEN` is set to at least 32 characters.

**Body:**
```json
{
  "event": "unsubscribe",           // Optional. Only unsubscribe, unsubscribed, spam, hard_bounce, hardBounce, complaint act (any case); other events get 200 and change nothing
  "email": "jane@example.com"       // Or "emails": [...], up to 100. Other fields are ignored, so Brevo's marketing payload works as is
}
```

**Response (200):**
```json
{ "processed": 1 }
```

`processed` counts the people it unsubscribed: every lead of each email, whatever the source, with one `lead-capture:lead.unsubscribed` per person. An unknown email or one already unsubscribed changes nothing.

**Errors:** `401` `Unauthorized` (wrong or missing token), `400` for a body that is not JSON, or `InvalidBody` (not a JSON object, a non-string `event`, neither or both of `email` and `emails`, more than 100 emails, or a value that is not an email), `429` past 20 requests per minute from one address. See [the guide](./lead-capture.md#inbound-unsubscribes-from-your-email-tool).

### List Leads (Admin)

```
GET /api/v1/apps/lead-capture/admin/leads?search=jane&filter=toDelete&page=1
```

**Authentication:** Required, an app administrator (`role: "admin"`). No tenant needed.

**Query:** `search` (email or source, case-insensitive), `filter` (`all` or `toDelete`), `page` (50 leads per page).

**Response:**
```json
{
  "data": {
    "leads": [
      {
        "id": "2f1c6a52-6f0e-4b7a-9d55-0c5a8f1e2b3c",
        "email": "jane@example.com",
        "source": "calculator",
        "notice": "newsletter-v1",
        "noticeText": "By giving your email you join our newsletter.",
        "noticeShownAt": "2026-12-28T10:00:00.000Z",
        "payload": { "hours": 3 },
        "createdAt": "2026-12-28T10:00:00.000Z",
        "lastSeenAt": "2026-12-28T10:00:00.000Z",
        "unsubscribedAt": null,
        "toDelete": false
      }
    ],
    "total": 1,
    "toDeleteCount": 0,
    "page": 1,
    "perPage": 50,
    "retentionDays": 1095
  }
}
```

`toDelete` is true when `lastSeenAt` is older than `retentionDays`. `toDeleteCount` counts every flagged lead, whatever the search.

**Errors:** `401` signed out, `403` not an administrator.

### Export Leads as CSV (Admin)

```
GET /api/v1/apps/lead-capture/admin/leads/export?search=&filter=all
```

**Authentication:** Same as the list.

**Response (200):** `text/csv`, every lead that matches, with the columns `email`, `source`, `notice`, `notice_shown_at`, `created_at`, `last_seen_at`, `unsubscribed_at`, `to_delete` and `payload`. Recorded in the audit log (`plugin.custom`, action `leads.exported`) with the number of leads, not the search.

### Delete a Lead (Admin)

```
DELETE /api/v1/apps/lead-capture/admin/leads/:id
```

**Authentication:** Same as the list, with the CSRF token of the session.

**Response (204):** the lead is erased. Recorded in the audit log (`plugin.custom`, action `lead.deleted`) with its id, not its email.

**Errors:** `404` `LeadNotFound`.

---

## Plugin: Analytics

SaaS KPI tracking plugin. Subscribes to auth and billing hooks to track DAU/MAU, MRR/ARR, Churn, LTV, and ARPU.

**Base URL:** `/api/v1/apps/analytics`

**Note:** This plugin requires the tenant to have it enabled first via `POST /api/v1/plugins/analytics/enable`.

Figures start on the day the plugin is enabled. Sign-ins, subscriptions and payments that happen while it is disabled are not recorded.

Roles:
- Active users and cohorts: every role.
- Overview, MRR, revenue, funnels, alerts, reports and exports: owners, admins and members. Other roles, viewers and custom roles included, get `403` `Forbidden`.
- Admin config: owners and admins.

Periods (`from`, `to`):
- A period has at most 3650 days. A longer one returns `400` `ValidationError`.
- A missing or invalid date takes its default value: the last 30 days, or 180 days for cohorts.
- When `from` is after `to`, the period is the day `to`. `POST /reports/run` returns `400` instead.

An unexpected failure returns `500` `ServerError`.

### Overview

```
GET /api/v1/apps/analytics/overview
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Response:**
```json
{
  "data": {
    "dau": 42,
    "mau": 350,
    "mrr": 499900,
    "arr": 5998800,
    "churnRate": 2.5,
    "ltv": 1200000,
    "arpu": 14283,
    "currency": "usd",
    "asOf": "2026-02-06T12:00:00.000Z"
  }
}
```

All monetary values are in cents (e.g., 499900 = $4,999.00).

### Active Users

```
GET /api/v1/apps/analytics/active-users?from=2026-01-01&to=2026-01-31
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Query Parameters:**
- `from` (optional): Start date (YYYY-MM-DD). Defaults to 30 days ago.
- `to` (optional): End date (YYYY-MM-DD). Defaults to today.

**Response:**
```json
{
  "data": {
    "period": {
      "from": "2026-01-01",
      "to": "2026-01-31"
    },
    "points": [
      { "date": "2026-01-01", "count": 42 },
      { "date": "2026-01-02", "count": 38 }
    ]
  }
}
```

### MRR

```
GET /api/v1/apps/analytics/mrr?from=2026-01-01&to=2026-01-31
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Query Parameters:**
- `from` (optional): Start date (YYYY-MM-DD). Defaults to 30 days ago.
- `to` (optional): End date (YYYY-MM-DD). Defaults to today.

**Response:**
```json
{
  "data": {
    "period": {
      "from": "2026-01-01",
      "to": "2026-01-31"
    },
    "points": [
      {
        "date": "2026-01-01",
        "mrr": 499900,
        "arr": 5998800,
        "currency": "usd",
        "newSubscriptions": 3,
        "cancellations": 1
      }
    ]
  }
}
```

### Revenue

```
GET /api/v1/apps/analytics/revenue?from=2026-01-01&to=2026-01-31
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Query Parameters:**
- `from` (optional): Start date (YYYY-MM-DD). Defaults to 30 days ago.
- `to` (optional): End date (YYYY-MM-DD). Defaults to today.

**Response:**
```json
{
  "data": {
    "totalRevenue": 1500000,
    "currency": "usd",
    "ltv": 750000,
    "invoiceCount": 25,
    "period": {
      "from": "2026-01-01",
      "to": "2026-01-31"
    }
  }
}
```

### Cohorts

```
GET /api/v1/apps/analytics/cohorts?from=2026-01-01&to=2026-03-31
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Response:**
```json
{
  "data": {
    "period": {
      "from": "2026-01-01",
      "to": "2026-03-31"
    },
    "cohorts": [
      {
        "cohortDate": "2026-01-01",
        "cohortSize": 100,
        "day7Count": 45,
        "day14Count": 37,
        "day30Count": 21,
        "day7RetentionRate": 45,
        "day14RetentionRate": 37,
        "day30RetentionRate": 21
      }
    ]
  }
}
```

### Funnels

```
GET /api/v1/apps/analytics/funnels?from=2026-01-01&to=2026-01-31
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Response:**
```json
{
  "data": {
    "period": {
      "from": "2026-01-01",
      "to": "2026-01-31"
    },
    "steps": [
      {
        "id": "active_users",
        "label": "Active users",
        "count": 350,
        "conversionFromPrevious": null
      },
      {
        "id": "subscriptions_created",
        "label": "Subscriptions created",
        "count": 30,
        "conversionFromPrevious": 8.57
      },
      {
        "id": "invoices_paid",
        "label": "Invoices paid",
        "count": 21,
        "conversionFromPrevious": 70
      }
    ],
    "overallConversionRate": 6,
    "failedPaymentCount": 2
  }
}
```

### Alerts and Threshold Evaluation

```
GET /api/v1/apps/analytics/alerts/evaluate?from=2026-01-01&to=2026-01-31
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Response:**
```json
{
  "data": {
    "evaluatedAt": "2026-02-13T12:00:00.000Z",
    "triggeredCount": 1,
    "evaluations": [
      {
        "rule": {
          "id": "alert-high-churn",
          "name": "High churn warning",
          "metric": "churnRate",
          "operator": "gt",
          "threshold": 5,
          "severity": "warning",
          "enabled": true
        },
        "currentValue": 7.2,
        "triggered": true
      }
    ]
  }
}
```

### Custom Reports

```
GET /api/v1/apps/analytics/reports/custom
```

Runs saved report definitions from analytics admin config.

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Response:** `data` in each report has the shape of the route of its dataset.
```json
{
  "data": {
    "reports": [
      {
        "definition": {
          "id": "report-overview-30d",
          "name": "Overview (30d)",
          "dataset": "overview",
          "fromDaysAgo": 30,
          "toDaysAgo": 0
        },
        "generatedAt": "2026-02-13T12:00:00.000Z",
        "data": {}
      }
    ]
  }
}
```

### Run Ad-hoc Report

```
POST /api/v1/apps/analytics/reports/run
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Request Body:**
```json
{
  "dataset": "funnel",
  "from": "2026-01-01",
  "to": "2026-01-31"
}
```

Supported datasets:
- `overview`
- `active_users`
- `mrr`
- `revenue`
- `cohort`
- `funnel`

**Response:** `{ "data": { "dataset", "period", "generatedAt", "data" } }`. A missing or unknown dataset returns `400` `ValidationError`.

### Data Export (CSV / Excel / PDF)

```
GET /api/v1/apps/analytics/exports?format=csv&dataset=overview&from=2026-01-01&to=2026-01-31
```

**Authentication:** Required
**Headers:**
- `X-Tenant-ID`: Required tenant ID

**Query Parameters:**
- `format` (required): `csv`, `excel`, or `pdf`
- `dataset` (required): one of the supported datasets
- `from` (optional): Start date (YYYY-MM-DD)
- `to` (optional): End date (YYYY-MM-DD)

The response is an attachment named `analytics-<dataset>-<date>` with the extension `.csv`, `.xls` or `.pdf`. A PDF shows 40 rows at most. In the CSV, text that a spreadsheet would run as a formula is prefixed with `'`, also after a `;`, a tab or a line break inside a value. Plain numbers (`-5`) are exported unchanged. A value that contains a `;` or a tab is always quoted.

### Admin Config (Owner/Admin only)

```
GET /api/v1/apps/analytics/admin/config
PUT /api/v1/apps/analytics/admin/config
```

Admin config schema:
```json
{
  "customReports": [
    {
      "id": "report-overview-30d",
      "name": "Overview (30d)",
      "dataset": "overview",
      "fromDaysAgo": 30,
      "toDaysAgo": 0
    }
  ],
  "alertRules": [
    {
      "id": "alert-high-churn",
      "name": "High churn warning",
      "metric": "churnRate",
      "operator": "gt",
      "threshold": 5,
      "severity": "warning",
      "enabled": true
    }
  ],
  "funnelSteps": ["Active users", "Subscriptions created", "Invoices paid"]
}
```

- `metric`: `dau`, `mau`, `mrr`, `arr`, `churnRate`, `ltv`, `arpu`, `overallConversionRate` or `failedPaymentCount`. `operator`: `gt`, `gte`, `lt` or `lte`. `severity`: `info`, `warning` or `critical`.
- `PUT` keeps the value of the keys that the body omits. It does not enable the plugin.
- At most 25 reports, 25 alert rules and 3 funnel labels. Invalid entries are dropped, and an empty list restores the defaults. Reports with a `fromDaysAgo` above 3650 are dropped too.
- `503` `ServiceUnavailable`: the config could not be saved because a core service is not available.

---

## Chatbot Plugin

Base prefix: `/api/v1/apps/chatbot`

All routes require authentication and the `chat` feature to be enabled.

### Admin Configuration (admin/owner only)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/config` | Get current provider config (API key masked), available tiers, and model options |
| PUT | `/config` | Upsert provider config (provider, model, mode, API key, tier, temperature, etc.) |

#### PUT `/config` body:

```json
{
  "provider": "openai",
  "model": "gpt-4o",
  "mode": "support",
  "apiKey": "sk-...",
  "requiredTierSlug": "tier1",
  "systemPrompt": "Custom instructions...",
  "temperature": 0.7,
  "maxTokens": 4096
}
```

- `provider` is `openai`, `anthropic` or `google`. `model` must be one of the models that `GET /config` lists for it.
- `mode` is `support` or `assistant`.
- `apiKey` is required the first time and optional on updates (omit to keep existing key). It is never returned: `hasApiKey` tells whether there is one.
- `requiredTierSlug` can be `null` for no tier restriction
- `temperature` goes from 0 to 2 (default 0.7), `maxTokens` from 1 to 128000 (default 4096). `systemPrompt` is cut at 10,000 characters.
- Other fields than `apiKey` are not kept when omitted: they return to their default value.
- `GET /config` returns `"config": null` until the provider is configured.
- An invalid value returns `400` `ValidationError`.

### Knowledge Base (admin/owner only)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/knowledge` | List knowledge documents for tenant |
| POST | `/knowledge` | Create knowledge document |
| PUT | `/knowledge/:id` | Update knowledge document |
| DELETE | `/knowledge/:id` | Delete knowledge document |

The body of `POST` and `PUT` is `{ "title", "content" }`, with at most 200 and 100,000 characters.

### Conversations (authenticated users, tier-gated)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/conversations` | List user's conversations (`?limit=`, default 50, max 100) |
| POST | `/conversations` | Create new conversation (`{ "title"? }`) |
| GET | `/conversations/:id` | Get conversation with all messages |
| DELETE | `/conversations/:id` | Delete conversation |
| POST | `/conversations/:id/escalate` | Ask for human support (see below) |

- A user only reaches their own conversations. Another one returns `404` `NotFound`.
- Viewers can read their conversations, but not create, delete or escalate one, nor send messages: `403` `Forbidden`.
- Until an admin saves the provider config, conversation and message routes return `503` `ChatbotNotConfigured`. Escalation does not need it.

### Messages (streaming)

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/conversations/:id/messages` | Send message, returns streaming text response |

#### POST `/conversations/:id/messages` body:

```json
{
  "content": "Hello, can you help me?"
}
```

Response is a streamed text response (`text/plain; charset=utf-8`). `content` has at most 32,000 characters.

- The provider receives at most 60,000 characters of knowledge and history: the newest messages, up to 32,000 characters, then the newest documents. The last document is cut to fit.
- A failure before the first byte is a JSON error: `503` `ConfigurationError`, `ProviderError` or `StreamingError`. An answer without text is a failure.
- A failure after the first byte cuts the connection, so an incomplete response is an error, not a short answer.
- The stream ends once the answer is saved. The answer is also saved when the browser disconnects.
- After a failure the user's message stays in the conversation, and no answer is saved.

### Escalation

`POST /conversations/:id/escalate`, with an optional `{ "reason": "..." }` (500 characters at most), asks the support plugin to create a ticket. The assistant can do the same during a conversation, in both modes.

| Status | Error | Meaning |
|--------|-------|---------|
| `200` | | A ticket was created. A system message is added to the conversation. Response: `{ "data": { "escalated": true, "message": "..." } }` |
| `404` | `NotFound` | Unknown conversation |
| `409` | `AlreadyEscalated` | The conversation already has a ticket, or another request is creating it |
| `503` | `TicketNotCreated` | No ticket: the support plugin is not installed, not enabled for the tenant, or failed. The request can be repeated |

### Tier Gating

When `required_tier_slug` is set on the provider config, conversation and message routes, except escalation, check the tenant's subscription tier level. Returns `403` with:
```json
{
  "error": "TIER_REQUIRED",
  "message": "Your subscription plan does not include chatbot access"
}
```

### Modes

- **support**: AI answers from admin-managed knowledge base documents (the 20 latest, within the limit of [Messages](#messages-streaming))
- **assistant**: AI searches the knowledge base with a tool when it needs to

### Hooks

- `chatbot:message.created` — dispatched when an answer is saved
- `chatbot:conversation.escalated` — dispatched on escalation. A ticket counts as created only when a listener succeeds

---

## Notifications Plugin

Base prefix: `/api/v1/apps/notifications`

All routes require authentication and the `preferences` feature to be enabled. Every role reads its own preferences. Every role except `viewer` changes them, custom roles included: a viewer gets `403` `AuthzDenied`.

The preferences decide which in-app notifications are created, for the core and for every plugin.

### Preferences

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/preferences` | List current user's notification preferences |
| PUT | `/preferences` | Batch upsert preferences |
| GET | `/preferences/types` | List known notification types with labels |

#### PUT `/preferences` body:

```json
{
  "preferences": [
    { "notificationType": "messaging.message.received", "channel": "in_app", "enabled": true },
    { "notificationType": "messaging.message.received", "channel": "email", "enabled": false }
  ]
}
```

- `preferences` must be an array of 1-50 items
- `notificationType` accepts letters, digits, `_` and dots (max 200 chars)
- `channel` must be one of: `in_app`, `email`
- `enabled` must be a boolean
- Uses `ON CONFLICT` upsert: creates new or updates existing preference
- Returns all the preferences of the user. An invalid item returns `400` `ValidationError` and nothing is saved

#### GET `/preferences/types` response:

Returns known notification types with descriptions and available channels:

```json
{
  "data": [
    {
      "type": "messaging.message.received",
      "label": "New message",
      "description": "When you receive a direct or group message",
      "channels": ["in_app", "email"]
    }
  ]
}
```

| Type | Channels | Sent when |
|------|----------|-----------|
| `messaging.message.received` | `in_app`, `email` | You receive a direct or group message |
| `collab.mention.created` | `in_app`, `email` | You are mentioned in a comment |
| `calendar.event.reminder` | `in_app`, `email` | An event is about to start |
| `support.ticket.created` | `in_app` | Someone opens a support ticket (owners and admins) |
| `support.ticket.updated` | `in_app` | The status of a ticket you opened changes |
| `support.ticket.assigned` | `in_app` | A support ticket is assigned to you |
| `support.comment.added` | `in_app` | An agent replies to a ticket you opened, or its creator comments on a ticket assigned to you. Owners and admins get the comments of the creator when no owner or admin is assigned |
| `forms.response.submitted` | `in_app` | Someone answers a form you own |
| `wiki.page.published` | `in_app` | Someone publishes a wiki page you created |
| `collab.comment.created`, `calendar.event.invite`, `tenant.invitation.received` | `in_app`, `email` | Never: nothing sends them today |
| `tenant.member.joined` | `in_app` | Never: nothing sends it today |

### Delivery

- A notification is not created when its recipient switched off its type for `in_app`. This changes nothing for the other recipients.
- A type without a saved preference is delivered, also when it is not in the list. `PUT /preferences` accepts such types.
- The `email` channel is saved but has no effect: no notification is sent by e-mail.
- When the tenant has not enabled the plugin, or when the preference cannot be read, the notification is delivered.
- When the `preferences` feature is off, the saved preferences are kept but ignored.
- The plugin does this with the core filter `notification:deliver`. A listener of this filter sees the tenant's own feature switches.

### Database

- `plugin_notifications_preferences` (tenant-scoped, RLS)
  - UNIQUE constraint: `(tenant_id, user_id, notification_type, channel)`

---

## Messaging Plugin

Base prefix: `/api/v1/apps/messaging`

All routes require authentication and the `messaging` feature to be enabled.

Viewers and custom roles are read-only: they can read conversations, mark them as read and leave them. Any other change returns `403` `Forbidden`.
Only participants reach a conversation: the others get `403` `Forbidden`. An unknown conversation returns `404` `NotFound`.

### Conversations

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/conversations` | List user's conversations with unread counts + last message + participants |
| POST | `/conversations` | Create direct or group conversation |
| GET | `/conversations/:id` | Get conversation with participants + recent messages (`?limit=`, default 50, max 100) |
| PUT | `/conversations/:id` | Update group name (group admin only) |
| DELETE | `/conversations/:id` | Leave conversation |

#### POST `/conversations` body (direct):

```json
{
  "type": "direct",
  "participantIds": [42]
}
```

- Exactly 1 other participant required (self auto-added)
- Deduplicates: returns existing direct conversation, with `200` instead of `201`, if one exists with same participants

#### POST `/conversations` body (group):

```json
{
  "type": "group",
  "name": "Project Team",
  "participantIds": [42, 43, 44]
}
```

- At least 2 other participants required (self auto-added as admin)
- `name` is required for groups (max 200 chars)
- Max 50 participants total

For both types, every participant must be a member of the workspace, otherwise `400` `ValidationError`.

#### PUT `/conversations/:id` body:

```json
{
  "name": "New Group Name"
}
```

- Group admin only, group conversations only. A direct conversation returns `400` `InvalidOperation`

Leaving returns `{ "data": { "left": true } }`. A conversation that nobody is left in is deleted.

### Messages

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/conversations/:id/messages` | Paginated messages (`?limit=50&beforeId=X&afterId=Y`) |
| POST | `/conversations/:id/messages` | Send message (notifies other participants) |
| PUT | `/conversations/:id/messages/:messageId` | Edit own message |
| DELETE | `/conversations/:id/messages/:messageId` | Soft-delete own message |

#### POST `/conversations/:id/messages` body:

```json
{
  "content": "Hello everyone!"
}
```

- Content max 10,000 characters
- Sends notification (`messaging.message.received`) to other participants, with a link to `/apps/messaging?conversation=<id>`
- Auto-marks conversation as read for sender
- Dispatches `messaging:message.sent` hook

Editing or deleting the message of someone else returns `404` `NotFound`. Deleting returns `{ "data": { "deleted": true } }`.

#### Pagination

- `beforeId` — fetch older messages (DESC, reversed to chronological)
- `afterId` — fetch newer messages (ASC)
- Default limit: 50, max: 100

### Read Markers

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/conversations/:id/read` | Mark conversation as read (sets last_read_message_id) |

Returns `{ "data": { "read": true, "lastReadMessageId": 120 } }`, with `null` for a conversation without messages.

### Participants

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/conversations/:id/participants` | Add participants (group admin only) |
| DELETE | `/conversations/:id/participants/:userId` | Remove participant (group admin only) |

#### POST `/conversations/:id/participants` body:

```json
{
  "userIds": [45, 46]
}
```

- Group conversations only, admin role required. A direct conversation returns `400` `InvalidOperation`
- Every user must be a member of the workspace, otherwise `400` `ValidationError`
- Skips already-existing participants (ON CONFLICT DO NOTHING)
- Returns updated participant list with user details

An admin cannot remove themselves with the `DELETE` route (`400` `InvalidOperation`): use `DELETE /conversations/:id` to leave.

When a participant leaves a group or the workspace and the group has no admin left who can manage it, the participant who joined first among those with the workspace role `owner`, `admin` or `member` becomes admin. If only viewers and custom roles are left and none of them is admin, the one who joined first becomes admin, but their workspace role still refuses the management routes.

### User Search

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/users/search` | Search tenant users (`?q=term&limit=20`) |

- With less than 2 characters the list is empty
- Max 20 results
- `403` `E_CAPABILITY_DENIED` when the plugin was not granted access to the users of the tenant

### Unread Count

Unread count = messages where `id > participant.last_read_message_id AND sender_id != current_user AND deleted_at IS NULL`.

### Database

- `plugin_messaging_conversations` (tenant-scoped, RLS)
- `plugin_messaging_participants` (tenant-scoped, RLS) — UNIQUE `(conversation_id, user_id)`
- `plugin_messaging_messages` (tenant-scoped, RLS)

### Hooks

- `messaging:conversation.created` — dispatched when a conversation is created
- `messaging:message.sent` — dispatched when a message is sent

Listened, only when the plugin is enabled at that time:
- `team:member_removed`, `team:member_left` and `team:member_added` — remove the member from the group conversations of the tenant, and delete the groups nobody is left in. A member who comes back must be added to a group again. Direct conversations are kept, for both participants

---

## Forms Plugin

Base prefix: `/api/v1/apps/forms`

Typeform-like feedback and satisfaction surveys with conversational UX. Tier C plugin.

### Forms CRUD (authenticated)

| Method | Endpoint | Description | Auth |
|--------|----------|-------------|------|
| GET | `/forms` | List forms for tenant | `forms.form.read` |
| POST | `/forms` | Create new form | `forms.form.write` |
| GET | `/forms/:id` | Get form details | `forms.form.read` |
| PUT | `/forms/:id` | Update form | `forms.form.write` |
| DELETE | `/forms/:id` | Delete form | `forms.form.delete` |
| POST | `/forms/:id/publish` | Publish form | `forms.form.write` |
| POST | `/forms/:id/close` | Close form | `forms.form.write` |

- `POST /forms` body: `{ "title", "description"?, "slug"? }`. `title` has at most 255 characters.
- `PUT /forms/:id` accepts `title`, `description`, `slug`, `theme`, `settings` (`requireEmail`, `maxResponses`, `allowMultipleSubmissions`), `questions` (each with an `id`, a `type` and a `title`) and `thankYouMessage`.
- A slug is unique in the workspace.
- `allowMultipleSubmissions` is off by default: a second response with the same `respondentEmail`, whatever its case, is refused. Responses without an e-mail are not compared.
- A form needs at least one question to be published.
- `DELETE` returns `204`.

Errors:
- `403` `AuthzDenied`
- `404` `FormNotFound`, `ResponseNotFound`
- `422` `ValidationError`, with the fields in `errors`

### Responses (authenticated)

| Method | Endpoint | Description | Auth |
|--------|----------|-------------|------|
| GET | `/forms/:id/responses` | List responses (paginated, searchable) | `forms.response.read` |
| GET | `/forms/:id/responses/:rid` | Get single response | `forms.response.read` |
| DELETE | `/forms/:id/responses/:rid` | Delete response | `forms.response.delete` |

The list accepts `page`, `per_page` (default 50, max 100) and `search`, on the name and e-mail of the respondent. Newest first, with `"meta": { "total", "page", "perPage", "lastPage" }`.

### Analytics & Export (authenticated)

| Method | Endpoint | Description | Auth |
|--------|----------|-------------|------|
| GET | `/forms/:id/analytics` | Get form analytics summary (90 days) | `forms.analytics.read` |
| GET | `/forms/:id/export/csv` | Export responses as CSV | `forms.response.read` |

- Analytics: `{ "data": { "totalViews", "totalStarts", "totalCompletions", "completionRate", "avgCompletionTimeSeconds", "dailyBreakdown" } }`. `completionRate` is completions divided by starts, from 0 to 1. The figures cover the latest 90 days with activity.
- The CSV is the attachment `form-<id>-responses.csv`. The route needs the `X-Tenant-ID` header like the others, so fetch it instead of linking to it. Values that a spreadsheet would run as a formula are prefixed with `'`, also after a `;`, a tab or a line break inside a value. Plain numbers (`-5`, `+33612345678`) are exported unchanged. A value that contains a `;` or a tab is always quoted.
- The export is streamed in batches, oldest response first. `500` `ExportFailed`: the responses cannot be read. A failure after the first batch cuts the connection.

### Public Routes (no auth)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/public/:tenantId/:slug` | Get a published form of a workspace by slug. Counts a view |
| POST | `/public/:tenantId/:slug/start` | Count a visitor who starts to answer. Returns `204` |
| POST | `/public/:tenantId/:slug/submit` | Submit response (rate limited: 10/min per IP) |

The routes name the workspace because two workspaces can use the same slug. They also have the limit of all public plugin routes, 20 requests per minute per IP.

A slug has at most 255 characters: letters of any alphabet, digits, `-` and `_`. Creating or updating a form with another slug returns `422`.

#### POST `/public/:tenantId/:slug/submit` body:

```json
{
  "respondentEmail": "user@example.com",
  "respondentName": "John Doe",
  "answers": [
    { "questionId": "q1", "value": "Very satisfied" },
    { "questionId": "q2", "value": 9 }
  ],
  "metadata": {
    "durationSeconds": 120
  }
}
```

Returns `201`. The `forms:response.submitted` hook runs for every response. The creator of the form gets a `forms.response.submitted` notification that links to `/apps/forms/<id>/responses`, only for the first response of the form in each clock hour. It contains nothing the visitor sent. If the hook or the notification fails, the response is still saved.

Limits, `422` `ValidationError` beyond them:
- One answer per question.
- `long_text`: 10,000 characters, `url`: 2048, `email`: 255, `phone` and `date`: 50, other texts: 1000. A longer option of the question raises its limit.
- As many choices as the question has options, or 100 when it has none.
- 100,000 characters for all the answers together.
- `respondentEmail` and `respondentName`: 255 characters.

Answers to questions that the form does not have are ignored, not refused. So is an invalid `durationSeconds`.

Without `minValue` and `maxValue`, a `rating` goes from 0 to 5, an `opinion_scale` and an `nps` from 0 to 10.

Errors of the public routes:
- `400` `TenantRequired`: `:tenantId` is not a valid id
- `403` `PluginDisabled`: the workspace has not enabled the plugin
- `404` `FormNotFound`: no published form has this slug
- `422` `ValidationError`: a required answer or e-mail is missing, an answer is over a limit above, or an e-mail (`respondentEmail` included), URL, number or scale value is invalid
- `422` `FormClosed`: the form reached `maxResponses`
- `422` `AlreadySubmitted`: a response has the same e-mail and the form does not allow multiple submissions
- `429` `RateLimited`: more than 10 submissions per minute

### Abilities

- `forms.form.read` — owner, admin, member, viewer
- `forms.form.write` — owner, admin, member
- `forms.form.delete` — owner, admin
- `forms.response.read` — owner, admin, member
- `forms.response.delete` — owner, admin
- `forms.analytics.read` — owner, admin, member

Custom roles have no access.

### Hooks

- `forms:form.published` — dispatched when a form is published
- `forms:form.closed` — dispatched when a form is closed
- `forms:response.submitted` — dispatched when a new response is submitted (`formId`, `responseId`, `tenantId`)

### Question Types

`short_text`, `long_text`, `email`, `phone`, `url`, `number`, `dropdown`, `multiple_choice`, `checkboxes`, `rating`, `opinion_scale`, `yes_no`, `date`, `nps`, `welcome_screen`, `statement`

### Database

- `plugin_forms_forms` (tenant-scoped, RLS) — form definitions with questions as JSONB
- `plugin_forms_responses` (tenant-scoped, RLS) — submitted responses with answers as JSONB
- `plugin_forms_form_analytics` (tenant-scoped, RLS) — daily analytics (views, starts, completions)

---

## Support Plugin

Base prefix: `/api/v1/apps/support`

### User Routes

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/categories` | List active categories |
| GET | `/config/mode` | Get support mode (chatbot availability, bypass categories) |
| POST | `/tickets` | Create a new ticket (subject, description, categorySlug) |
| GET | `/tickets` | List own tickets (`?status=&limit=&beforeId=`, `limit` default 20, max 100) |
| GET | `/tickets/:id` | Get ticket detail with public comments |
| POST | `/tickets/:id/comments` | Add comment to own ticket |
| POST | `/tickets/:id/reopen` | Reopen a resolved/closed ticket |
| POST | `/tickets/:id/csat` | Submit CSAT rating (1-5) on resolved ticket, which closes it |

- `POST /tickets` body: `{ "subject", "description", "categorySlug" }`, with at most 200 and 10,000 characters. The category must be active. The priority is always `normal`: only an agent changes it.
- `POST /tickets/:id/comments` body: `{ "content" }`, 5000 characters at most. A comment on a ticket `waiting_on_customer` moves it to `in_progress`.
- `POST /tickets/:id/csat` body: `{ "rating", "comment"? }`. The comment is cut at 500 characters.
- A user only reaches the tickets they created. Another one returns `404` `NotFound`.

### Admin Routes

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/admin/tickets` | List all tickets of the tenant |
| GET | `/admin/tickets/:id` | Get ticket detail with all comments (including internal) |
| PUT | `/admin/tickets/:id` | Update ticket status/priority (`{ "status"?, "priority"? }`) |
| POST | `/admin/tickets/:id/assign` | Assign ticket to a user (`{ "assigneeId": number }`), or remove the assignee (`{ "assigneeId": null }`) |
| POST | `/admin/tickets/:id/comments` | Add comment (`{ "content", "visibility"? }`: `public` by default, or `internal`) |
| GET | `/admin/tickets/:id/activity` | Get ticket activity log |
| GET | `/admin/stats` | Get support stats (open, unassigned, SLA %, avg response, avg CSAT) |
| GET | `/admin/config` | Get support configuration |
| PUT | `/admin/config` | Update support configuration (categories, SLA, auto-close) |

`GET /admin/tickets` filters on `status`, `priority`, `categorySlug` and `assignedToUserId`, sorts with `sortBy` (`created_at`, `updated_at`, `priority`, `ticket_number`) and `sortOrder` (`asc`, `desc`), and pages with `limit` (default 20, max 100) and `beforeId`. It never returns tickets of another tenant: with another `tenantId` the list is empty.

- `priority` sorts by urgency, from `low` to `urgent` in `asc` order.
- `beforeId` returns the tickets with a smaller id. It needs `sortBy` `created_at` or `ticket_number` in `desc` order, which is the default. With another order it returns `422` `ValidationError`: use `limit` alone.

Status transitions:
- `open` → `in_progress`
- `in_progress` → `waiting_on_customer`, `resolved`, `open`
- `waiting_on_customer` → `in_progress`, `resolved`, `open`
- `resolved` → `open`, `closed`
- `closed` → `open`

Assigning an `open` ticket moves it to `in_progress`. The assignee must be an owner or admin of the tenant (`400` `ValidationError`).

Changing the priority also sets the resolution target of the new priority, and the response target while the ticket has no first response. Both count from the creation of the ticket. A ticket without any target has no `slaStatus`.

`PUT /admin/config` keeps the value of the keys that the body omits:
- `categories`: `[{ "slug", "label", "description"?, "isActive"?, "sortOrder"?, "isBypass"? }]`
- `bypassCategories`: slugs of existing categories
- `slaProfiles`, `defaultProfile`: response and resolution targets, in whole hours per priority
- `autoCloseAfterDays`: integer from 0 to 90, 7 by default. `0` turns auto-close off

### Errors

| Status | Error | Meaning |
|--------|-------|---------|
| `400` | `ValidationError` | Invalid ticket id, status, priority or assignee |
| `403` | `AuthzDenied`, `Forbidden` | The role does not allow the action |
| `404` | `NotFound` | Unknown ticket |
| `409` | `TicketClosed` | A user comments on a closed ticket |
| `409` | `InvalidTransition` | The status change is not in the list above, or the ticket to reopen is neither resolved nor closed |
| `409` | `InvalidState`, `AlreadySubmitted` | CSAT on a ticket that is not resolved, or already rated |
| `422` | `ValidationError` | Invalid body or query, with the fields in `errors`. Text with a null character is refused |
| `503` | `CoreFacadeUnavailable` | A core service the plugin needs is not available to it |

### Feature gates

- Disabled route features return `403` with `E_FEATURE_DISABLED`.
- `tickets` gates the user routes, `admin` the admin routes.

### Auto-close

The job `support:auto-close-resolved` closes the tickets that have been resolved for `autoCloseAfterDays` days without any activity during that time. Activity is every entry of the ticket's activity log: comments, internal notes included, and changes of status, priority or assignee. Each one restarts the delay. The job only runs when the operator schedules `node ace plugins:run-jobs` (see "Tâches planifiées des plugins" in the README), for example every hour:

```bash
node ace plugins:run-jobs support support:auto-close-resolved
```

- One run closes at most 200 tickets per tenant, those resolved for the longest time first. The next run takes the rest.
- A closed ticket has the same hooks and notification as when an agent closes it. The activity log shows no actor.

### Notifications

- Agents get links to `/apps/support/admin/<id>`: owners and admins for a new ticket, the assignee for an assignment. A comment of the creator goes to the assignee while they are an owner or admin, otherwise to all owners and admins.
- The creator of the ticket gets links to `/apps/support/<id>` for a status change or a public reply.

### Authorization

- `support.ticket.create` — all roles except viewer, custom roles included
- `support.ticket.read` — all roles
- `support.ticket.comment` — all roles except viewer, custom roles included
- `support.admin.read` — owner, admin
- `support.admin.manage` — owner, admin

### Hooks

**Defined (emitted by support plugin):**
- `support:ticket.created` — when a ticket is created
- `support:ticket.updated` — when ticket status/priority changes
- `support:ticket.assigned` — when a ticket is assigned
- `support:ticket.resolved` — when a ticket is resolved
- `support:ticket.closed` — when a ticket is closed
- `support:comment.added` — when a comment is added
- `support:csat.submitted` — when CSAT rating is submitted

**Listened (consumed by support plugin):**
- `chatbot:conversation.escalated` — creates a ticket from chatbot escalation, and fails when it cannot, so that the chatbot can tell the user. The ticket belongs to the user of the conversation, in the category `general` with the priority `normal` and no SLA target. It sends no notification and no `support:ticket.created` hook. If the escalation request fails afterwards, the ticket is undone
- `team:member_removed`, `team:member_left` — unassign the tickets of the former member that are not resolved or closed. Only when the plugin is enabled at that time

### Chatbot Escalation Route

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/v1/apps/chatbot/conversations/:id/escalate` | Escalate conversation to human support (dispatches `chatbot:conversation.escalated` hook). See [Chatbot Plugin](#chatbot-plugin) |

### Database

- `plugin_support_tickets` (tenant-scoped, RLS) — support tickets with SLA tracking and CSAT
- `plugin_support_comments` (tenant-scoped, RLS) — ticket comments (public/internal)
- `plugin_support_activity_log` (tenant-scoped, RLS) — ticket activity history
- `plugin_chatbot_conversations.escalated_at` — added column for escalation tracking
- `plugin_chatbot_conversations.support_ticket_id` — nullable column, not a foreign key. Nothing fills it today

---

## Referrals Plugin

Base prefix: `/api/v1/apps/referrals`

A tenant shares a referral link. When a tenant that signed up with it pays its first invoice, the referrer gets a payout. Today the core does not send the referral code at sign-up, so no sign-up is attributed and no automatic payout is created (see Attribution).

### Routes

| Method | Endpoint | Description | Access |
|--------|----------|-------------|--------|
| GET | `/profile/link` | Referral code, link and figures of the tenant | Every role |
| POST | `/public/visits` | Record a visit of a referral link | Public, no tenant needed |
| GET | `/admin/settings` | Read the platform settings | App admin |
| PUT | `/admin/settings` | Update the platform settings | App admin |
| GET | `/admin/overview` | Figures of the current tenant (`?email=`, see below) | App admin |
| PUT | `/admin/tenants/:tenantId/policy` | Set the policy of one tenant | App admin |
| GET | `/admin/payouts` | List the payouts of the current tenant (`?status=`) | App admin |
| POST | `/admin/payouts/manual` | Create a payout for the current tenant | App admin |
| POST | `/admin/payouts/process` | Pay the due payouts of the current tenant | App admin |

App admin means `user.role === 'admin'`, not the tenant role. Other users get `403` `Forbidden`. Invalid values return `400` `ValidationError`.

### Feature gates

- Disabled route features return `403` with `E_FEATURE_DISABLED`.
- `profile_referrals` gates `/profile/link`.
- `admin_referrals` gates the settings, overview and policy routes.
- `payouts` gates the payout routes.

#### GET `/profile/link` response:

```json
{
  "data": {
    "referralCode": "r12-9f3ac1d2",
    "referralLink": "https://app.example.com/register?ref=r12-9f3ac1d2",
    "stats": {
      "visits": 40,
      "registrations": 5,
      "paid": 2,
      "pendingRewards": 1,
      "paidRewards": 1
    }
  }
}
```

#### POST `/public/visits` body:

```json
{
  "referralCode": "r12-9f3ac1d2",
  "source": "newsletter"
}
```

- Returns `201` with `{ "data": { "recorded": true, "referralCode": "..." } }`. `source` is optional.
- `400` `ValidationError`: missing or malformed code.
- `404` `ReferralCodeNotFound`: unknown code, or the referrer has not enabled the plugin.
- The IP address and the user agent are stored as hashes.

#### PUT `/admin/settings` body:

```json
{
  "successEventDefault": "paid",
  "attributionWindowDaysDefault": 60,
  "attributionModel": "last_click",
  "holdPeriodDays": 30,
  "benefitMode": "hybrid",
  "fixedAmountCents": 500,
  "fixedAmountCurrency": "usd",
  "commissionPercent": 10,
  "payoutMethodDefault": "coupon",
  "autoRewardEnabled": true,
  "autoRewardMinSuccessfulReferrals": 1
}
```

- These are the default values. An omitted field keeps its value. Only these settings and the policy of the tenant apply: the plugin's own configuration does not change them.
- Amounts are in the smallest unit of the currency (cents for `usd`). `attributionWindowDaysDefault` and `holdPeriodDays` go from 1 to 365, `commissionPercent` from 0 to 100.
- `successEventDefault` is `visit`, `registration` or `paid`. It decides what `successfulReferrals` counts, and so when `autoRewardMinSuccessfulReferrals` is reached. A payout always comes from a paid invoice.
- `benefitMode` is `fixed`, `commission` (a percentage of the invoice) or `hybrid` (both added).
- `payoutMethodDefault` is `coupon`, `cash` or `both`.
- `holdPeriodDays` is the time between the invoice and the moment the payout is due.
- `attributionWindowDaysDefault` is the longest time between the registration and the first payment, in days of 24 hours. A later first payment earns nothing. Set it longer than your longest free trial.
- `autoRewardEnabled: false` still records the paid referrals but creates no payout: use `POST /admin/payouts/manual`. Turning it on again does not pay the referrals of the past.
- `autoRewardMinSuccessfulReferrals`: payouts start with the referral that reaches this number. The ones before it never get a payout.
- `fixedAmountCurrency` is the 3-letter currency of `fixedAmountCents`, and the default currency of manual payouts. A commission is in the currency of the invoice.
- A payout that cannot be computed is created as `blocked`, for you to pay by hand: `currency_mismatch` (`hybrid`, with an invoice in another currency than `fixedAmountCurrency`; the amount is the commission alone) or `currency_unknown` (the invoice has no currency).

#### GET `/admin/overview` response:

```json
{
  "data": {
    "rows": [
      {
        "tenantId": 12,
        "referralCode": "r12-9f3ac1d2",
        "visits": 40,
        "registrations": 5,
        "paid": 2,
        "successfulReferrals": 2,
        "averageLtvCents": 4900
      }
    ],
    "bestReferrer": {
      "tenantId": 12,
      "referralCode": "r12-9f3ac1d2",
      "visits": 40,
      "registrations": 5,
      "paid": 2,
      "successfulReferrals": 2,
      "averageLtvCents": 4900
    }
  }
}
```

- `rows` only holds the current tenant. `bestReferrer` is the same row, or `null` when there is none.
- `?email=` returns the row only when the e-mail address of the tenant's owner contains this text. It returns `403` `E_CAPABILITY_DENIED` when the plugin has no access to the users.

#### PUT `/admin/tenants/:tenantId/policy` body:

```json
{
  "successEventOverride": null,
  "attributionWindowDaysOverride": null,
  "payoutMethodOverride": "cash",
  "isFraudBlocked": false
}
```

- `null` returns to the platform setting. An omitted field keeps its value.
- `isFraudBlocked: true` blocks the pending payouts of the tenant and the next ones. `false` does not release the payouts already blocked.

#### POST `/admin/payouts/manual` body:

```json
{
  "amountCents": 1000,
  "currency": "usd",
  "payoutMethod": "coupon",
  "note": "Goodwill"
}
```

Returns `201`. The payout is `pending` and due at once. `payoutMethod` is `coupon` by default, `currency` is `fixedAmountCurrency`. `note` is optional.

### Payouts

A payout has `id`, `tenantId`, `conversionId`, `payoutMethod`, `amountCents`, `currency`, `status`, `failureReason`, `holdReleaseAt` and `createdAt`. The response of the manual route has no `failureReason`.

`status` is `pending`, `paid`, `reversed`, `blocked` or `failed`.

`POST /admin/payouts/process` dispatches `referrals:payout.coupon.requested` or `referrals:payout.cash.requested` for each due payout, with `payoutId`, `idempotencyKey`, `tenantId`, `amountCents` and `currency`. It returns:

```json
{
  "data": {
    "processed": 1,
    "unhandled": 2,
    "pendingBeforeRun": 3
  },
  "message": "Referral payout processing run completed"
}
```

- A payout is `paid` only when its hook has at least one listener and all of them succeeded. A listener that does not pay must not throw. No bundled plugin listens to these hooks: without a plugin that pays, payouts stay `pending`.
- When no listener succeeded, the payout stays `pending` and is tried again 5 minutes later at the earliest, by the next call of the route. Nothing runs in the background.
- When some listeners succeeded and others failed, the payout becomes `failed` with `partially_handled`. It is not tried again: check by hand whether it was paid.
- `unhandled` counts all the due payouts that the run did not pay.
- `failureReason` in `GET /admin/payouts` tells why: `no_handler`, `handler_failed`, `partially_handled`, `webhooks_plugin_required` (a `cash` payout needs the tenant to have enabled the webhooks plugin), `fraud_blocked`, `currency_mismatch` or `currency_unknown`.
- A listener can receive the same payout again, for example when the run fails after it paid. It must not pay the same `idempotencyKey` twice. A reward that is reversed and then created again has a new `payoutId` but keeps its `idempotencyKey`.

### Attribution

- A registration is attributed when the `auth:registered` hook carries a `referralCode`. The core does not send it today, so sign-ups from a referral link are not attributed. The rules below apply once it does.
- A tenant belongs to the first referrer it is attributed to.
- A referred tenant earns its referrer one payout, from its first paid invoice. Renewals earn nothing, and invoices of 0 are ignored. The referred tenant does not need the plugin. While the referrer has it disabled, invoices create no payout.
- When a payment of the referred tenant fails or its subscription is cancelled, its `pending` or `failed` payout is reversed, even while the referrer has the plugin disabled. This only applies to the subscription the tenant pays for, and never to an invoice that is already paid. Its next paid invoice creates the payout again if `autoRewardEnabled` is on, without the methods already paid.

### Abilities

- `referrals.profile.read` — all roles
- `referrals.admin.read`, `referrals.admin.manage`, `referrals.payout.manage` — owner, admin. The admin routes check the app admin role instead

### Hooks

**Defined:**
- `referrals:visit.recorded`
- `referrals:conversion.registered`
- `referrals:conversion.paid`
- `referrals:payout.coupon.requested`
- `referrals:payout.cash.requested`
- `referrals:payout.reversed`

**Listened:** `auth:registered`, `billing:invoice_paid`, `billing:payment_failed`, `billing:subscription_cancelled`

### Database

- `plugin_referrals_profiles`, `plugin_referrals_visits`, `plugin_referrals_conversions`, `plugin_referrals_payouts` (tenant-scoped, RLS)
- `plugin_referrals_admin_settings`, `plugin_referrals_conversion_index` (global)
- The current schema version is 3. Run the migrations before starting the API with this version of the plugin.

---

## Experiments Plugin (A/B Testing)

Base prefix: `/api/v1/apps/experiments`

### Admin Routes (require app admin role)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/experiments` | List all experiments (optional `?status=running`) |
| GET | `/experiments/:id` | Get experiment with variants |
| POST | `/experiments` | Create experiment (name, key, type, trafficPercentage, targetingRules) |
| PUT | `/experiments/:id` | Update experiment |
| DELETE | `/experiments/:id` | Delete experiment (cascades variants, assignments, events) |
| POST | `/experiments/:id/start` | Start experiment (draft/paused -> running) |
| POST | `/experiments/:id/pause` | Pause experiment (running -> paused) |
| POST | `/experiments/:id/complete` | Complete experiment (set winner, running/paused -> completed) |

- `key`: 3 to 100 lowercase letters, digits and hyphens, unique on the platform. It cannot be changed.
- `trafficPercentage`: integer from 0 to 100, 100 by default. Raising it only adds users.
- To start, an experiment needs at least two variants, exactly one of them the control.
- A completed experiment, its variants and its events cannot be changed. The whole experiment can be deleted.
- Start, pause and complete return the experiment with its `variants`. `DELETE` returns `204`.

### Variant Routes (admin only)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/experiments/:id/variants` | List variants for experiment |
| POST | `/experiments/:id/variants` | Create variant (name, key, weight, isControl, featureOverrides) |
| PUT | `/experiments/:id/variants/:vid` | Update variant |
| DELETE | `/experiments/:id/variants/:vid` | Delete variant |

`weight` is an integer from 0 to 1000, 50 by default. The variant `key` is unique in the experiment and cannot be changed.

Once the experiment has started, the control variant cannot be replaced, deleted or joined by a second one: `422` `InvalidState`.

### Assignment & Tracking (any authenticated user)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/resolve/:experimentKey` | Resolve variant for current user (sticky assignment) |
| POST | `/events` | Track conversion/engagement event (experimentKey, eventType, eventValue, metadata) |

- `/resolve` returns `{ "data": { "inExperiment": false } }` when the experiment does not exist, is not running, or does not include the user.
- `eventType` has at most 100 characters. `eventValue` is a number, below 100,000,000,000.
- `/events` returns `201`, or `404` `AssignmentNotFound` when the user has no variant of the experiment.
- `metadata` has at most 4096 bytes of JSON.
- At most 1000 events are stored per user and experiment, all tenants together. The next one returns `422` `EventLimitReached`.
- Tracking an event of a completed experiment returns `422` `InvalidState`.

### Results (admin only)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/experiments/:id/results` | Get results with statistical analysis (Z-test) |
| GET | `/experiments/:id/assignments` | List all assignments for experiment (`?page=&per_page=`, `per_page` default 50, max 100) |

Assignments come with `"meta": { "total", "page", "perPage", "lastPage" }`.

### Errors

- `403` `AdminRequired`: an admin route called by another user
- `404` `ExperimentNotFound`, `VariantNotFound`, `AssignmentNotFound`
- `422` `ValidationError`
- `422` `InvalidState`: the status of the experiment does not allow the action
- `422` `EventLimitReached`: the user has 1000 events in the experiment

### Request/Response Examples

**Create experiment:**
```json
POST /api/v1/apps/experiments/experiments
{
  "name": "New Onboarding Flow",
  "key": "new-onboarding-flow",
  "description": "Test the new step-by-step onboarding",
  "hypothesis": "New onboarding will increase activation rate by 15%",
  "type": "ab_test",
  "trafficPercentage": 80,
  "targetingRules": {
    "tenantIds": [1, 2],
    "roles": ["member", "admin"],
    "emailDomains": ["company.com"]
  }
}
```

**Create variant:**
```json
POST /api/v1/apps/experiments/experiments/1/variants
{
  "name": "Control",
  "key": "control",
  "weight": 50,
  "isControl": true
}
```

**Resolve variant (response):**
```json
GET /api/v1/apps/experiments/resolve/new-onboarding-flow
{
  "data": {
    "inExperiment": true,
    "experimentId": 1,
    "experimentKey": "new-onboarding-flow",
    "variantId": 2,
    "variantKey": "treatment-a",
    "featureOverrides": { "new_onboarding": true }
  }
}
```

**Track event:**
```json
POST /api/v1/apps/experiments/events
{
  "experimentKey": "new-onboarding-flow",
  "eventType": "conversion",
  "eventValue": 1,
  "metadata": { "step": "signup_complete" }
}
```

**Complete experiment:**
```json
POST /api/v1/apps/experiments/experiments/1/complete
{
  "winnerVariantId": 2
}
```

### Authorization

Admin-only routes check `user.role === 'admin'` (app-level admin, not tenant role). Regular users can only resolve variants and track events.

App admins manage the experiments of every tenant. Resolving a variant and tracking an event find the experiment by key in any tenant. A user keeps the same variant in every tenant they use. The assignment belongs to the tenant where it was made, an event to the tenant of its request. Row level security keeps the rows of each tenant apart: only the queries of the plugin above read across tenants.

### Abilities

- `experiments.experiment.read` — admin only (via route handler check)
- `experiments.experiment.write` — admin only
- `experiments.experiment.delete` — admin only
- `experiments.assignment.read` — any authenticated user (own only via resolve)
- `experiments.event.write` — any authenticated user
- `experiments.results.read` — admin only

### Hooks

- `experiments:experiment.started` — dispatched when experiment status changes to running
- `experiments:experiment.completed` — dispatched when experiment is completed (includes winnerVariantId)
- `experiments:variant.assigned` — dispatched when a user is auto-assigned to a variant
- `experiments:event.tracked` — dispatched when a conversion/engagement event is tracked

### Statistical Analysis

Results endpoint performs Z-test for two proportions:
- Compares conversion rates between control and test variants. A conversion is an event of type `conversion`, counted once per user
- Reports: p-value, confidence level (percent), uplift (percent, relative to the control), z-score
- Flags `isSignificant` when p < 0.05
- Flags `sampleSizeSufficient` when both variants have n >= 30
- For multivariate tests: gives the `uplift` of each variant against control, and `statistical` is `null`

### Database

- `plugin_experiments_experiments` (tenant-scoped, RLS) — experiment definitions with targeting rules
- `plugin_experiments_variants` (tenant-scoped, RLS) — variant definitions with feature overrides
- `plugin_experiments_assignments` (tenant-scoped, RLS) — sticky user-to-variant assignments (unique per experiment+user)
- `plugin_experiments_events` (tenant-scoped, RLS) — conversion/engagement events per assignment
