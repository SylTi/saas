import app from '@adonisjs/core/services/app'
import { HttpContext, ExceptionHandler } from '@adonisjs/core/http'
import { PluginActorRequiredError } from '@saas/plugins-core'
import { isRbacDeniedError } from '#services/rbac_guard'
import { AuditContext } from '#services/audit_context'
import { AUDIT_EVENT_TYPES } from '#constants/audit_events'
import { PluginFeatureDisabledError } from '#services/plugins/plugin_feature_policy_service'
import { PluginBillingError } from '#services/plugins/plugin_billing_service'
import { AuthzDeniedError } from '#exceptions/authz_errors'
import { runDetachedFromRequest } from '#utils/rls_transaction'

/**
 * HTTP status of an exception; anything without a valid one is an unexpected error.
 */
function statusOf(error: unknown): number {
  const status = typeof error === 'object' && error !== null && 'status' in error && error.status
  return typeof status === 'number' ? status : 500
}

export default class HttpExceptionHandler extends ExceptionHandler {
  /**
   * In debug mode, the exception handler will display verbose errors
   * with pretty printed stack traces.
   */
  protected debug = !app.inProduction

  /**
   * The method is used for handling errors and returning
   * response to the client
   */
  async handle(error: unknown, ctx: HttpContext): Promise<unknown> {
    // Makes the context middlewares roll back the request transaction
    ctx.requestFailed = true

    if (error instanceof PluginFeatureDisabledError) {
      return ctx.response.forbidden(error.toResponse())
    }

    if (error instanceof PluginBillingError || error instanceof PluginActorRequiredError) {
      return ctx.response.status(error.status).send(error.toResponse())
    }

    if (error instanceof AuthzDeniedError) {
      return ctx.response.forbidden(error.toResponse())
    }

    // Handle RBAC denied errors with proper 403 response
    if (isRbacDeniedError(error)) {
      // Emit audit event for permission denial
      // Detached: the denial must stay recorded when the request is rolled back
      const audit = new AuditContext(ctx)
      runDetachedFromRequest(() =>
        audit.emit(AUDIT_EVENT_TYPES.RBAC_PERMISSION_DENIED, undefined, {
          deniedActions: error.deniedActions,
          path: ctx.request.url(),
        })
      )

      return ctx.response.forbidden({
        error: 'RbacDenied',
        message: error.message,
        deniedActions: error.deniedActions,
      })
    }

    // Unexpected errors can carry SQL or other internals in their message. The client gets
    // an id to quote; report() logs the original error under the same id (x-request-id).
    const status = statusOf(error)
    if (!this.debug && status >= 500) {
      return ctx.response.status(status).send({
        error: 'InternalServerError',
        message: 'An unexpected error occurred',
        requestId: ctx.request.id(),
      })
    }

    return super.handle(error, ctx)
  }
}
