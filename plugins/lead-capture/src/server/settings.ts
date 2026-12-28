/**
 * Lead Capture Plugin - Settings
 *
 * Read from the environment of the API at each use, so a changed value applies at the next
 * request. Leads belong to the app, not to a workspace: there is no per-workspace config.
 */

export const DEFAULT_RATE_LIMIT_PER_HOUR = 10
/** Three years: the usual guidance for prospects (CNIL) */
export const DEFAULT_RETENTION_DAYS = 3 * 365
export const PAYLOAD_MAX_BYTES = 4096
export const ID_MAX_LENGTH = 64
/** A shorter inbound token turns the inbound webhook off */
export const INBOUND_TOKEN_MIN_LENGTH = 32

export interface LeadCaptureSettings {
  /** Sources a lead may come from. Empty: the plugin stores nothing */
  sources: string[]
  /** Submissions accepted per client address and hour */
  rateLimitPerHour: number
  webhookUrl: string | null
  /** Notice texts by id. Empty: any notice id is accepted */
  notices: Record<string, string>
  /** Leads without contact for longer are flagged to delete */
  retentionDays: number
  /** Public origin of the API (APP_URL), for the unsubscribe links. Null: nothing is stored */
  apiOrigin: string | null
  /** Secret of the inbound unsubscribe webhook. Null: the route answers 404 */
  inboundToken: string | null
}

/** Settings of a plugin that collects leads */
export type EnabledSettings = LeadCaptureSettings & { apiOrigin: string }

/** A source to collect leads from, and APP_URL for their unsubscribe links */
export function isEnabled(settings: LeadCaptureSettings): settings is EnabledSettings {
  return settings.sources.length > 0 && settings.apiOrigin !== null
}

export type SettingsEnv = Record<string, string | undefined>

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** Ids of sources and notices: letters, digits, `.`, `_` and `-`, at most 64 characters */
export function isValidId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= ID_MAX_LENGTH && ID_PATTERN.test(value)
}

/** Text of a configured notice, or null: never a key inherited from Object.prototype */
export function noticeText(settings: LeadCaptureSettings, id: string): string | null {
  return Object.hasOwn(settings.notices, id) ? settings.notices[id] : null
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value?.trim())
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

function readNotices(value: string | undefined): Record<string, string> {
  if (!value?.trim()) return {}
  try {
    const parsed: unknown = JSON.parse(value)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => isValidId(entry[0]) && typeof entry[1] === 'string'
      )
    )
  } catch {
    return {}
  }
}

/** Not the address the API listens on, such as 0.0.0.0 in a container: links must work */
function readOrigin(env: SettingsEnv): string | null {
  const configured = env.APP_URL?.trim()
  if (!configured) return null
  try {
    const url = new URL(configured)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null
  } catch {
    return null
  }
}

/** At least INBOUND_TOKEN_MIN_LENGTH characters, or null */
function readInboundToken(env: SettingsEnv): string | null {
  const token = env.LEAD_CAPTURE_INBOUND_TOKEN?.trim() ?? ''
  return token.length >= INBOUND_TOKEN_MIN_LENGTH ? token : null
}

/** An inbound token is set but too short, so the inbound webhook is off */
export function isInboundTokenTooShort(env: SettingsEnv = process.env): boolean {
  return Boolean(env.LEAD_CAPTURE_INBOUND_TOKEN?.trim()) && readInboundToken(env) === null
}

export function readSettings(env: SettingsEnv = process.env): LeadCaptureSettings {
  return {
    sources: [
      ...new Set(
        (env.LEAD_CAPTURE_SOURCES ?? '')
          .split(',')
          .map((source) => source.trim())
          .filter(isValidId)
      ),
    ],
    rateLimitPerHour: positiveInteger(env.LEAD_CAPTURE_RATE_LIMIT, DEFAULT_RATE_LIMIT_PER_HOUR),
    webhookUrl: env.LEAD_CAPTURE_WEBHOOK_URL?.trim() || null,
    notices: readNotices(env.LEAD_CAPTURE_NOTICES),
    retentionDays: positiveInteger(env.LEAD_CAPTURE_RETENTION_DAYS, DEFAULT_RETENTION_DAYS),
    apiOrigin: readOrigin(env),
    inboundToken: readInboundToken(env),
  }
}
