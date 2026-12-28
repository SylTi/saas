/**
 * Plugin Mail Service
 *
 * `mail.send()` of a Tier C or main-app plugin granted "core:service:mail:send": a mail through the core
 * mail service, so with the provider and the sender address the app configured. The plugin
 * picks the recipients and the content, never the sender.
 */

import limiter from '@adonisjs/limiter/services/main'
import vine from '@vinejs/vine'
import {
  PluginMailError,
  type PluginMailMessage,
  type PluginMailResult,
  type PluginMailService,
} from '@saas/plugins-core'
import { AUDIT_EVENT_TYPES } from '@saas/shared'
import { auditEventEmitter } from '#services/audit_event_emitter'
import MailService from '#services/mail_service'
import { isPlaceholderEmail } from '#utils/email'

export const MAIL_CAPABILITY = 'core:service:mail:send'

const MAX_RECIPIENTS = 5
const MAX_SUBJECT_LENGTH = 200
const MAX_BODY_BYTES = 100 * 1024
export const MAIL_RATE_LIMIT = { requests: 60, duration: '1 minute' } as const

/**
 * A plain address: isEmail alone also accepts quoted local parts, which may hold spaces, line
 * breaks and commas that some providers would read as more recipients or headers.
 */
const PLAIN_ADDRESS = /^[^\s\p{Cc}"(),:;<>\\@]+@[^\s\p{Cc}"(),:;<>\\@]+$/u

function invalid(message: string): PluginMailError {
  return new PluginMailError('E_MAIL_INVALID', message)
}

function validateBody(name: 'html' | 'text', value: unknown): void {
  if (typeof value !== 'string') {
    throw invalid(`The ${name} body must be a string`)
  }
  if (name === 'html' && value.trim().length === 0) {
    throw invalid('The html body is required')
  }
  if (Buffer.byteLength(value, 'utf8') > MAX_BODY_BYTES) {
    throw invalid(`The ${name} body exceeds ${MAX_BODY_BYTES} bytes`)
  }
}

/**
 * What is wrong with an address a plugin gave, null when it is a plain email address of a mailbox
 */
export function addressProblem(address: unknown): string | null {
  if (
    typeof address !== 'string' ||
    !PLAIN_ADDRESS.test(address) ||
    !vine.helpers.isEmail(address)
  ) {
    return `"${String(address)}" is not an email address`
  }
  if (isPlaceholderEmail(address)) {
    return `"${address}" belongs to an account without an email address`
  }
  return null
}

/**
 * The recipients of a valid message. Throws E_MAIL_INVALID otherwise.
 */
function validateMessage(message: PluginMailMessage): string[] {
  const to = [message.to].flat()
  if (to.length === 0 || to.length > MAX_RECIPIENTS) {
    throw invalid(`A mail goes to 1 to ${MAX_RECIPIENTS} recipients`)
  }
  for (const address of to) {
    const problem = addressProblem(address)
    if (problem) {
      throw invalid(problem)
    }
  }

  const { subject } = message
  if (typeof subject !== 'string' || subject.trim().length === 0) {
    throw invalid('The subject is required')
  }
  if (subject.length > MAX_SUBJECT_LENGTH) {
    throw invalid(`The subject exceeds ${MAX_SUBJECT_LENGTH} characters`)
  }
  if (/[\r\n]/.test(subject)) {
    throw invalid('The subject must be a single line')
  }

  validateBody('html', message.html)
  if (message.text !== undefined) {
    validateBody('text', message.text)
  }
  return to
}

/**
 * Counts the mail in the allowance of the plugin. Throws E_MAIL_RATE_LIMITED when it is used up.
 */
async function consumeAllowance(pluginId: string): Promise<void> {
  const allowance = limiter.use(MAIL_RATE_LIMIT)
  const key = `pluginMail_${pluginId}`
  const allowed = await allowance.attempt(key, () => true)
  if (!allowed) {
    const seconds = await allowance.availableIn(key)
    throw new PluginMailError(
      'E_MAIL_RATE_LIMITED',
      `Plugin "${pluginId}" sent ${MAIL_RATE_LIMIT.requests} mails in the last minute: ` +
        `try again in ${seconds} seconds`
    )
  }
}

export function createPluginMailService(pluginId: string): PluginMailService {
  const mailService = new MailService()
  return {
    async send(message: PluginMailMessage): Promise<PluginMailResult> {
      const to = validateMessage(message)
      await consumeAllowance(pluginId)

      const result = await mailService.send({
        to,
        subject: message.subject,
        html: message.html,
        text: message.text,
      })
      if (!result.success) {
        throw new PluginMailError('E_MAIL_DELIVERY', result.error ?? 'The mail was not sent')
      }

      auditEventEmitter.emit({
        tenantId: null,
        type: AUDIT_EVENT_TYPES.PLUGIN_CUSTOM,
        actor: { type: 'plugin', id: pluginId },
        meta: {
          event: 'plugin.mail.sent',
          recipientCount: to.length,
          messageId: result.id ?? null,
        },
      })
      return { id: result.id ?? null }
    },
  }
}
