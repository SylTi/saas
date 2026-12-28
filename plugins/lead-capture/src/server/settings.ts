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
  /** Public origin of the API, for the unsubscribe links */
  apiOrigin: string
}

export type SettingsEnv = Record<string, string | undefined>

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** Ids of sources and notices: letters, digits, `.`, `_` and `-`, at most 64 characters */
export function isValidId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= ID_MAX_LENGTH && ID_PATTERN.test(value)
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

function readOrigin(env: SettingsEnv): string {
  const configured = env.APP_URL?.trim()
  if (configured) {
    try {
      return new URL(configured).origin
    } catch {
      // Fall back to the address the API listens on
    }
  }
  return `http://${env.HOST || 'localhost'}:${env.PORT || '3333'}`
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
  }
}
