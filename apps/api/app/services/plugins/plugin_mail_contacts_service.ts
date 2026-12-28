/**
 * Plugin Mail Contacts Service
 *
 * `mailContacts` of a Tier C or main-app plugin granted "core:service:mail:contacts": the contact
 * list of the core mail provider (MAIL_PROVIDER and its list setting), and the notices its
 * webhooks send.
 */

import {
  PluginMailContactsError,
  type PluginMailContactResult,
  type PluginMailContactsService,
} from '@saas/plugins-core'
import MailContactsService, { type MailContactOperation } from '#services/mail_contacts_service'
import { addressProblem } from '#services/plugins/plugin_mail_service'

export const MAIL_CONTACTS_CAPABILITY = 'core:service:mail:contacts'

function validateEmail(email: unknown): void {
  const problem = addressProblem(email)
  if (problem) {
    throw new PluginMailContactsError('E_CONTACTS_INVALID', problem)
  }
}

export function createPluginMailContactsService(): PluginMailContactsService {
  const contacts = new MailContactsService()

  async function run(
    operation: MailContactOperation,
    email: string
  ): Promise<PluginMailContactResult> {
    validateEmail(email)
    const outcome = await contacts.run(operation, email)
    switch (outcome.status) {
      case 'done':
        return { done: true }
      case 'unavailable':
        return { done: false, reason: outcome.reason }
      case 'failed':
        throw new PluginMailContactsError('E_CONTACTS_DELIVERY', outcome.error, outcome.retryable)
    }
  }

  return {
    available: contacts.available,
    add: (email) => run('add', email),
    remove: (email) => run('remove', email),
    unsubscribe: (email) => run('unsubscribe', email),
    parseNotices: (payload) => contacts.parseNotices(payload),
  }
}
