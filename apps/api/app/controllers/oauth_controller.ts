import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import { DateTime } from 'luxon'
import type { ModelAttributes } from '@adonisjs/lucid/types/model'
import env from '#start/env'
import User from '#models/user'
import OAuthAccount from '#models/oauth_account'
import AuthService from '#services/auth_service'
import { hasRecentSignIn, PENDING_CHANGE_LIFETIME_MS } from '#services/session_user_provider'
import SignInService from '#services/sign_in_service'
import { createPersonalTenant } from '#services/personal_tenant'
import { signInPolicy, SignInPolicyUnavailableError } from '#services/sign_in_policy'
import { AuditContext } from '#services/audit_context'
import { AUDIT_EVENT_TYPES, type AuditEventType } from '#constants/audit_events'
import { USER_ROLES } from '#constants/roles'
import { systemOps } from '#services/system_operation_service'
import { canonicalizeEmail, placeholderEmail } from '#utils/email'
import { hookRegistry } from '@saas/plugins-core'
import {
  oauthProviders,
  type SupportedOAuthProvider as SupportedProvider,
} from '#services/oauth_providers'

type OAuthDriver = ReturnType<HttpContext['ally']['use']>

interface ProviderUser {
  id: string
  email: string | null
  emailVerificationState: 'verified' | 'unverified' | 'unsupported'
  name: string | null
  avatarUrl: string | null
  token: { token: string; refreshToken?: string | null; expiresAt?: Date | null }
}

// Session key for storing callback URLs keyed by OAuth state
const OAUTH_CALLBACKS_KEY = 'oauth_callbacks'

// Session key for the flows started by link(), keyed by OAuth state.
// Providers only know one callback URL, so sign-in and link flows both return to it.
const OAUTH_LINKS_KEY = 'oauth_links'

interface PendingLink {
  userId: number
  expiresAt: number
}

// Maximum number of pending OAuth flows to prevent session bloat
// (session store is cookie-based, so total size must stay small).
const MAX_PENDING_OAUTH_FLOWS = 3

// Maximum callback URL length to prevent session cookie bloat attacks.
const MAX_CALLBACK_URL_LENGTH = 512

/** Undoes what a sign-in wrote when the sign-in policy denies it */
class SignInDeniedError extends Error {}

function hasControlCharacter(value: string): boolean {
  return [...value].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)
}

export default class OAuthController {
  private authService = new AuthService()
  private signIn = new SignInService()
  private frontendUrl = env.get('FRONTEND_URL')

  /**
   * List the enabled OAuth providers, for the sign-in pages
   * GET /api/v1/auth/oauth/providers
   */
  async providers({ response }: HttpContext): Promise<void> {
    response.ok({ data: oauthProviders.enabled() })
  }

  /**
   * Redirect to OAuth provider
   * GET /api/v1/auth/oauth/:provider/redirect
   *
   * Accepts optional callbackUrl query param to redirect user after OAuth completes.
   * Uses OAuth state parameter as key to support concurrent flows (multiple tabs/windows).
   *
   * Flow:
   * 1. Redirect to the provider with a unique state parameter
   * 2. Extract state from the redirect URL
   * 3. Store callbackUrl in session keyed by state
   * 4. On callback, state from query params looks up the correct callbackUrl
   *
   * This works because OAuth state is unique per flow and survives the redirect
   * through the OAuth provider - no cookies needed for flow identification.
   */
  async redirect(ctx: HttpContext): Promise<void> {
    const { params, response, request, session } = ctx
    const provider = params.provider

    if (!this.checkEnabledProvider(response, provider)) {
      return
    }

    const state = await this.redirectToProvider(ctx, provider)

    if (state) {
      const callbackUrl = request.input('callbackUrl')
      if (callbackUrl && typeof callbackUrl === 'string') {
        // Security: Only allow relative paths to prevent open redirect
        // Also block backslash to prevent path traversal (matches frontend validation)
        // Limit length to prevent oversized session cookies (session is cookie-backed).
        if (
          callbackUrl.length <= MAX_CALLBACK_URL_LENGTH &&
          callbackUrl.startsWith('/') &&
          !callbackUrl.startsWith('//') &&
          !callbackUrl.includes('\\') &&
          // Browsers strip tab/newline from URLs, so "/\t/evil.com" would become "//evil.com"
          !hasControlCharacter(callbackUrl)
        ) {
          // Get or initialize the callbacks map in session
          const callbacks = (session.get(OAUTH_CALLBACKS_KEY) as Record<string, string>) || {}

          // Limit entries to prevent session bloat from abandoned flows
          this.limitPendingFlows(callbacks)

          // Store callback URL keyed by OAuth state
          callbacks[state] = callbackUrl
          session.put(OAUTH_CALLBACKS_KEY, callbacks)
        }
      }
    }
  }

  /**
   * Redirect to the provider and return the state identifying this flow.
   *
   * Uses the driver's `redirect` because `redirectUrl` only builds a URL: it neither
   * adds the state parameter nor sets the cookie the callback checks it against.
   */
  private async redirectToProvider(
    { ally, response }: HttpContext,
    provider: SupportedProvider
  ): Promise<string | null> {
    await ally.use(provider).redirect()
    return this.extractStateFromUrl(String(response.getHeader('location')))
  }

  /**
   * Extract state parameter from OAuth redirect URL.
   */
  private extractStateFromUrl(url: string): string | null {
    try {
      const parsed = new URL(url)
      return parsed.searchParams.get('state')
    } catch {
      return null
    }
  }

  /**
   * Limit pending entries to prevent session bloat from abandoned OAuth flows.
   * Removes oldest entries (FIFO) when limit is exceeded.
   */
  private limitPendingFlows(flows: Record<string, unknown>): void {
    const keys = Object.keys(flows)
    if (keys.length >= MAX_PENDING_OAUTH_FLOWS) {
      // Remove oldest entries (first in object iteration order)
      const toRemove = keys.slice(0, keys.length - MAX_PENDING_OAUTH_FLOWS + 1)
      for (const key of toRemove) {
        delete flows[key]
      }
    }
  }

  /**
   * Retrieve callback URL using OAuth state as key (without consuming).
   * Used to peek at the callback URL before OAuth validation completes. redirect() validated it.
   *
   * @param state - OAuth state parameter from callback
   * @param session - HTTP session
   * @returns The callback URL if found, undefined otherwise
   */
  private getCallbackUrl(
    state: string | null,
    session: HttpContext['session']
  ): string | undefined {
    if (!state) {
      return undefined
    }

    const callbacks = (session.get(OAUTH_CALLBACKS_KEY) as Record<string, string>) || {}
    // The state is the one of the request, and may not have been checked yet
    return Object.hasOwn(callbacks, state) ? callbacks[state] : undefined
  }

  /**
   * Consume (remove) callback URL entry from session.
   * Called only after OAuth validation succeeds to prevent losing the entry on failures.
   *
   * @param state - OAuth state parameter from callback
   * @param session - HTTP session
   */
  private consumeCallbackUrl(state: string | null, session: HttpContext['session']): void {
    if (!state) {
      return
    }

    const callbacks = (session.get(OAUTH_CALLBACKS_KEY) as Record<string, string>) || {}
    if (callbacks[state]) {
      delete callbacks[state]
      session.put(OAUTH_CALLBACKS_KEY, callbacks)
    }
  }

  /**
   * Handle OAuth callback
   * GET /api/v1/auth/oauth/:provider/callback
   *
   * Uses OAuth state from query params to look up the correct callbackUrl.
   *
   * LIMITATION: Concurrent OAuth flows for the SAME provider are not fully supported.
   * Ally uses a single state cookie per provider (e.g., google_oauth_state), so
   * starting OAuth in tab B overwrites tab A's state. Tab A will fail with
   * stateMisMatch() error. Different providers can run concurrently.
   *
   * The callbackUrl mapping by state ensures that when a flow succeeds, it gets
   * the correct callback URL for that specific flow.
   */
  async callback(ctx: HttpContext): Promise<void> {
    const { ally, params, response, request, session } = ctx
    const provider = params.provider

    // Get OAuth state from query params
    const state = request.input('state') as string | null
    // Not consumed before oauth.user() succeeds. The login page gets it after a failure.
    const callbackUrl = this.getCallbackUrl(state, session)

    if (!oauthProviders.isEnabled(provider)) {
      return this.redirectToLoginWithError(response, 'invalid_provider', callbackUrl)
    }

    const oauth = ally.use(provider)

    if (oauth.stateMisMatch()) {
      // This happens when: (1) session expired, (2) user started OAuth in another tab
      // for the same provider (overwrites state cookie), or (3) potential CSRF attack.
      return this.redirectToLoginWithError(response, 'session_expired', callbackUrl)
    }

    const linkUserId = this.consumeLinkFlow(state, session)
    if (linkUserId !== undefined) {
      return this.finishLinkFlow(ctx, provider, oauth, linkUserId)
    }

    if (oauth.accessDenied()) {
      return this.redirectToLoginWithError(response, 'access_denied', callbackUrl)
    }

    if (oauth.hasError()) {
      return this.redirectToLoginWithError(response, 'authentication_failed', callbackUrl)
    }

    try {
      const oauthUser = await oauth.user()
      const { user, isNewUser } = await this.resolveAllowedUser(oauthUser, provider)

      // OAuth flow fully succeeded - now safe to consume the callbackUrl
      this.consumeCallbackUrl(state, session)

      if (isNewUser) {
        this.reportRegistration(ctx, user)
      }

      if (user.mfaEnabled) {
        await this.signIn.startMfaChallenge(ctx, user, provider)
        return this.redirectToFrontend(response, '/login', { mfaRequired: 'true', callbackUrl })
      }

      await this.signIn.complete(ctx, user, provider, false)

      // Redirect to frontend with success (callbackUrl already retrieved at start of method)
      this.redirectToFrontend(response, '/auth/callback', {
        success: 'true',
        isNewUser: isNewUser.toString(),
        callbackUrl,
      })
    } catch (error) {
      if (error instanceof SignInPolicyUnavailableError) {
        throw error
      }
      if (error instanceof SignInDeniedError) {
        this.consumeCallbackUrl(state, session)
        return this.redirectToLoginWithError(response, 'sign_in_denied', callbackUrl)
      }
      logger.error({ err: error }, 'OAuth callback error')
      return this.redirectToLoginWithError(response, 'authentication_failed', callbackUrl)
    }
  }

  /**
   * Emit the audit event and plugin hooks of a first sign-in, once its account is committed
   */
  private reportRegistration(ctx: HttpContext, user: User): void {
    const audit = new AuditContext(ctx)
    audit.emitWithActor(AUDIT_EVENT_TYPES.AUTH_REGISTER, audit.createUserActor(user.id), {
      type: 'user',
      id: user.id,
    })
    void hookRegistry.doAction('team:created', {
      tenantId: user.currentTenantId!,
      ownerId: user.id,
      type: 'personal',
    })
    void hookRegistry.doAction('auth:registered', {
      userId: user.id,
      email: user.email,
      tenantId: user.currentTenantId,
    })
  }

  /**
   * Remember that a flow was started by link() for this user
   */
  private storeLinkFlow(state: string, userId: number, session: HttpContext['session']): void {
    const links = (session.get(OAUTH_LINKS_KEY) as Record<string, PendingLink>) || {}
    this.limitPendingFlows(links)
    links[state] = { userId, expiresAt: Date.now() + PENDING_CHANGE_LIFETIME_MS }
    session.put(OAUTH_LINKS_KEY, links)
  }

  /**
   * Get and remove the user who started a link flow.
   *
   * @returns null when the link has expired, undefined when the state belongs to a sign-in flow
   */
  private consumeLinkFlow(
    state: string | null,
    session: HttpContext['session']
  ): number | null | undefined {
    const links = (session.get(OAUTH_LINKS_KEY) as Record<string, PendingLink>) || {}
    if (!state || !Object.hasOwn(links, state)) {
      return undefined
    }

    const { [state]: link, ...remaining } = links
    session.put(OAUTH_LINKS_KEY, remaining)
    // Older sessions hold a plain user ID, without an end date: those links have expired too
    return link.expiresAt > Date.now() ? link.userId : null
  }

  /**
   * Finish a flow started by link(). Never signs anyone in: when the user who
   * started it is no longer signed in, or took too long, the flow fails.
   */
  private async finishLinkFlow(
    ctx: HttpContext,
    provider: SupportedProvider,
    oauth: OAuthDriver,
    linkUserId: number | null
  ): Promise<void> {
    const { auth, response } = ctx
    const isAuthenticated = await auth.use('web').check()
    const user = auth.use('web').user
    if (!isAuthenticated || !user || (linkUserId !== null && user.id !== linkUserId)) {
      return this.redirectToLoginWithError(response, 'session_expired')
    }
    if (linkUserId === null) {
      return this.redirectWithError(response, 'Failed to link account')
    }

    return this.linkProviderAccount(ctx, provider, oauth, user)
  }

  /**
   * Link OAuth account to existing user
   * GET /api/v1/auth/oauth/:provider/link
   */
  async link(ctx: HttpContext): Promise<void> {
    const { params, auth, response, session } = ctx
    const provider = params.provider
    const user = auth.user!

    if (!this.checkEnabledProvider(response, provider)) {
      return
    }

    // Check if already linked
    const existingAccount = await OAuthAccount.query()
      .where('user_id', user.id)
      .where('provider', provider)
      .first()

    if (existingAccount) {
      response.badRequest({
        error: 'AlreadyLinked',
        message: `Your account is already linked to ${provider}`,
      })
      return
    }

    // A linked provider outlives a password change, so a stolen session must not add one
    if (!hasRecentSignIn(ctx)) {
      return this.redirectWithError(response, 'recent_sign_in_required')
    }

    const state = await this.redirectToProvider(ctx, provider)
    if (state) {
      this.storeLinkFlow(state, user.id, session)
    }
  }

  /**
   * Handle OAuth link callback
   * GET /api/v1/auth/oauth/:provider/link/callback
   */
  async linkCallback(ctx: HttpContext): Promise<void> {
    const { ally, params, auth, request, response, session } = ctx
    const provider = params.provider
    const user = auth.user!

    if (!oauthProviders.isEnabled(provider)) {
      return this.redirectWithError(response, 'Invalid OAuth provider')
    }

    const state = request.input('state') as string | null
    // Only the user who started this flow with link() can finish it, and only once
    if (this.consumeLinkFlow(state, session) !== user.id) {
      return this.redirectWithError(response, 'Failed to link account')
    }

    return this.linkProviderAccount(ctx, provider, ally.use(provider), user)
  }

  /**
   * Link the provider account returned by the callback to a signed-in user
   */
  private async linkProviderAccount(
    ctx: HttpContext,
    provider: SupportedProvider,
    oauth: OAuthDriver,
    user: User
  ): Promise<void> {
    const { response } = ctx
    if (oauth.accessDenied() || oauth.stateMisMatch() || oauth.hasError()) {
      return this.redirectWithError(response, 'Failed to link account')
    }

    try {
      const oauthUser = await oauth.user()

      // Check if this OAuth account is already linked to another user
      const existingAccount = await OAuthAccount.query()
        .where('provider', provider)
        .where('provider_user_id', oauthUser.id)
        .first()

      if (existingAccount && existingAccount.userId !== user.id) {
        return this.redirectWithError(response, 'This account is already linked to another user')
      }

      await OAuthAccount.create(this.providerAccountRow(user.id, oauthUser, provider))

      this.auditProviderChange(ctx, AUDIT_EVENT_TYPES.AUTH_PROVIDER_LINK, user, provider)

      // Redirect to frontend with success
      this.redirectToFrontend(response, '/profile/settings', { success: 'true', provider })
    } catch (error) {
      logger.error({ err: error }, 'OAuth link callback error')
      return this.redirectWithError(response, 'Failed to link account')
    }
  }

  private auditProviderChange(
    ctx: HttpContext,
    type: AuditEventType,
    user: User,
    provider: SupportedProvider
  ): void {
    const audit = new AuditContext(ctx)
    audit.emitWithActor(
      type,
      audit.createUserActor(user.id),
      { type: 'user', id: user.id },
      { provider }
    )
  }

  /**
   * Unlink OAuth account
   * DELETE /api/v1/auth/oauth/:provider/unlink
   */
  async unlink(ctx: HttpContext): Promise<void> {
    const { params, auth, authDb, response } = ctx
    const provider = params.provider

    // A provider disabled since it was linked can still be removed
    if (!oauthProviders.isSupported(provider)) {
      response.badRequest({
        error: 'InvalidProvider',
        message: `Invalid OAuth provider: ${provider}`,
      })
      return
    }

    // Locked until the request ends, so that simultaneous requests cannot each count the
    // account that the other one removes
    const user = await User.query({ client: authDb })
      .where('id', auth.user!.id)
      .forUpdate()
      .firstOrFail()

    // Without a password, the user must keep another provider they can still sign in with
    const oauthAccounts = await OAuthAccount.query().where('user_id', user.id)
    const hasPassword = user.password !== null
    const hasOtherSignIn = oauthAccounts.some(
      (account) => account.provider !== provider && oauthProviders.isEnabled(account.provider)
    )

    if (!hasPassword && !hasOtherSignIn) {
      response.badRequest({
        error: 'CannotUnlink',
        message: 'You must have at least one login method. Set a password first.',
      })
      return
    }

    // Find and delete via instance method to ensure RLS hooks apply
    const accountToUnlink = await OAuthAccount.query()
      .where('user_id', user.id)
      .where('provider', provider)
      .first()

    if (accountToUnlink) {
      await accountToUnlink.delete()
      this.auditProviderChange(ctx, AUDIT_EVENT_TYPES.AUTH_PROVIDER_UNLINK, user, provider)
    }

    response.ok({
      message: `${provider} account has been unlinked`,
    })
  }

  /**
   * Get linked OAuth accounts
   * GET /api/v1/auth/oauth/accounts
   */
  async accounts({ auth, response }: HttpContext): Promise<void> {
    const user = auth.user!
    const accounts = await OAuthAccount.query().where('user_id', user.id)

    response.ok({
      data: accounts.map((account) => ({
        provider: account.provider,
        email: account.email,
        name: account.name,
        avatarUrl: account.avatarUrl,
        linkedAt: account.createdAt,
      })),
    })
  }

  /**
   * Get the user a provider account signs in to, if the sign-in policy allows it.
   *
   * The policy needs the local user, which this sign-in may have to create or link first.
   * Both happen in one transaction, so a denied sign-in leaves no account and no link.
   */
  private async resolveAllowedUser(
    oauthUser: ProviderUser,
    provider: SupportedProvider
  ): Promise<{ user: User; isNewUser: boolean }> {
    return systemOps.withSystemContext(async () => {
      const result = await this.findOrCreateUser(oauthUser, provider)
      if (await signInPolicy.check({ user: result.user, method: provider })) {
        throw new SignInDeniedError()
      }
      return result
    })
  }

  /**
   * Find or create user from OAuth data
   * Security: Only a verified provider email can match an account. Without one the
   * account is identified by the provider account alone.
   *
   * Uses system RLS context for tenant/membership creation since this is a
   * public OAuth callback without authenticated user context.
   */
  private async findOrCreateUser(
    oauthUser: ProviderUser,
    provider: SupportedProvider
  ): Promise<{ user: User; isNewUser: boolean }> {
    // First, check if we have an existing OAuth account (oauth_accounts has no RLS)
    const existingOAuth = await OAuthAccount.query()
      .where('provider', provider)
      .where('provider_user_id', oauthUser.id)
      .preload('user')
      .first()

    if (existingOAuth) {
      // Update tokens
      existingOAuth.accessToken = oauthUser.token.token
      existingOAuth.refreshToken = oauthUser.token.refreshToken || null
      existingOAuth.tokenExpiresAt = oauthUser.token.expiresAt
        ? DateTime.fromJSDate(oauthUser.token.expiresAt)
        : null
      await existingOAuth.save()

      return { user: existingOAuth.user, isNewUser: false }
    }

    // SECURITY: an email the provider did not verify proves nothing. It must neither
    // match an existing account nor reserve the address on a new one.
    const isEmailVerified = oauthUser.emailVerificationState === 'verified'
    const email = isEmailVerified && oauthUser.email ? oauthUser.email : null

    const existingUser = email ? await this.authService.findByEmail(email) : null
    if (existingUser) {
      const user = await this.linkToExistingUser(existingUser.id, oauthUser, provider)
      return { user, isNewUser: false }
    }

    // Create new user with personal tenant using system context
    // Uses system context because tenants and tenant_memberships have RLS
    const newUser = await systemOps.withSystemContext(async (trx) => {
      // Create user (users table has no RLS)
      const user = await User.create(
        {
          email: email ? await canonicalizeEmail(email) : placeholderEmail(provider, oauthUser.id),
          fullName: oauthUser.name,
          avatarUrl: oauthUser.avatarUrl,
          role: USER_ROLES.USER,
          emailVerified: email !== null,
          emailVerifiedAt: email ? DateTime.now() : null,
          password: null, // No password for OAuth-only users
          mfaEnabled: false,
        },
        { client: trx }
      )

      await createPersonalTenant(
        user,
        oauthUser.name || email?.split('@')[0] || `User ${user.id}`,
        trx
      )

      // Create OAuth account link (oauth_accounts has no RLS)
      await OAuthAccount.create(this.providerAccountRow(user.id, oauthUser, provider), {
        client: trx,
      })

      return user
    })

    return { user: newUser, isNewUser: true }
  }

  private providerAccountRow(
    userId: number,
    oauthUser: ProviderUser,
    provider: SupportedProvider
  ): Partial<ModelAttributes<OAuthAccount>> {
    const { token, refreshToken, expiresAt } = oauthUser.token
    return {
      userId,
      provider,
      providerUserId: oauthUser.id,
      email: oauthUser.email,
      name: oauthUser.name,
      avatarUrl: oauthUser.avatarUrl,
      accessToken: token,
      refreshToken: refreshToken || null,
      tokenExpiresAt: expiresAt ? DateTime.fromJSDate(expiresAt) : null,
    }
  }

  /**
   * Link a provider account to the user owning its verified email
   *
   * When the user never verified that email, the account may have been created by
   * someone else: it is handed over to the owner of the email first.
   */
  private async linkToExistingUser(
    userId: number,
    oauthUser: ProviderUser,
    provider: SupportedProvider
  ): Promise<User> {
    return systemOps.withSystemContext(async (trx) => {
      const user = await User.query({ client: trx }).where('id', userId).forUpdate().firstOrFail()

      if (!user.emailVerified) {
        await this.authService.claimUnverifiedAccount(user, trx)
      }

      await OAuthAccount.create(this.providerAccountRow(user.id, oauthUser, provider), {
        client: trx,
      })

      // Update avatar if not set
      if (!user.avatarUrl && oauthUser.avatarUrl) {
        user.avatarUrl = oauthUser.avatarUrl
        await user.save()
      }

      return user
    })
  }

  /**
   * Answer 400 for a provider this API does not know, 404 for one without credentials
   */
  private checkEnabledProvider(
    response: HttpContext['response'],
    provider: string
  ): provider is SupportedProvider {
    if (!oauthProviders.isSupported(provider)) {
      response.badRequest({
        error: 'InvalidProvider',
        message: `Invalid OAuth provider: ${provider}`,
      })
      return false
    }
    if (!oauthProviders.isEnabled(provider)) {
      response.notFound({
        error: 'ProviderNotEnabled',
        message: `OAuth provider not enabled: ${provider}`,
      })
      return false
    }
    return true
  }

  private redirectToFrontend(
    response: HttpContext['response'],
    path: string,
    params: Record<string, string | undefined>
  ): void {
    const redirectUrl = new URL(path, this.frontendUrl)
    for (const [name, value] of Object.entries(params)) {
      if (value !== undefined) {
        redirectUrl.searchParams.set(name, value)
      }
    }
    response.redirect(redirectUrl.toString())
  }

  /**
   * Report a failed sign-in. The login page is reachable without a session, unlike
   * /auth/callback, and shows one generic message whatever the code is.
   */
  private redirectToLoginWithError(
    response: HttpContext['response'],
    code: string,
    callbackUrl?: string
  ): void {
    this.redirectToFrontend(response, '/login', { error: code, callbackUrl })
  }

  /**
   * Report a failed link to a signed-in user. The page only recognises the code
   * 'recent_sign_in_required', and shows one generic message for anything else.
   */
  private redirectWithError(response: HttpContext['response'], message: string): void {
    this.redirectToFrontend(response, '/auth/callback', { error: message })
  }
}
