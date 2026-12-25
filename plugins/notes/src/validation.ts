/**
 * Notes Plugin - Request validation
 *
 * Checks request input before it reaches the database, so that invalid input
 * is answered with a 4xx instead of failing in a query.
 */

import { NOTE_CONTENT_MAX_LENGTH, NOTE_TITLE_MAX_LENGTH } from './types.js'
import { notesText } from './translations.js'

const MAX_INTEGER = 2_147_483_647
const DEFAULT_PAGE_SIZE = 50
const MAX_PAGE_SIZE = 100

export interface ValidationIssue {
  field: string
  message: string
  rule: string
}

export type ValidationResult<T> =
  | { data: T; errors?: undefined }
  | { data?: undefined; errors: ValidationIssue[] }

/**
 * Parse a positive integer that fits a Postgres `integer`. Returns null otherwise.
 */
export function parsePositiveInteger(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null

  const value = Number(raw)
  return value >= 1 && value <= MAX_INTEGER ? value : null
}

/**
 * Check a text field. Postgres text cannot store NUL characters.
 */
function checkText(field: string, value: unknown, maxLength: number): ValidationIssue | null {
  if (typeof value !== 'string' || value.includes('\0')) {
    return { field, message: notesText('api.validation.invalidText'), rule: 'string' }
  }
  if (value.length > maxLength) {
    return {
      field,
      message: notesText('api.validation.tooLong', { max: maxLength }),
      rule: 'maxLength',
    }
  }
  return null
}

function checkTitle(title: unknown): ValidationIssue | null {
  if (title === undefined || title === null || title === '') {
    return { field: 'title', message: notesText('api.validation.titleRequired'), rule: 'required' }
  }
  return checkText('title', title, NOTE_TITLE_MAX_LENGTH)
}

export interface NoteInput {
  /** Trimmed title, undefined when an update leaves it unchanged */
  title?: string
  /** undefined when absent, null to clear */
  content?: string | null
}

/**
 * Validate the body of a create or update request.
 */
export function validateNoteBody(
  body: Record<string, unknown>,
  options: { titleRequired: boolean }
): ValidationResult<NoteInput> {
  const { content } = body
  const title = typeof body.title === 'string' ? body.title.trim() : body.title
  const checkedTitle = options.titleRequired || title !== undefined

  const errors = [
    checkedTitle ? checkTitle(title) : null,
    content === undefined || content === null
      ? null
      : checkText('content', content, NOTE_CONTENT_MAX_LENGTH),
  ].filter((issue): issue is ValidationIssue => issue !== null)

  if (errors.length > 0) return { errors }
  return {
    data: {
      title: title as string | undefined,
      content: content as string | null | undefined,
    },
  }
}

/**
 * Validate list pagination. A limit above the maximum is lowered to it.
 */
export function validatePagination(
  query: Record<string, unknown>
): ValidationResult<{ page: number; limit: number }> {
  const page = query.page === undefined ? 1 : parsePositiveInteger(query.page)
  const limit = query.limit === undefined ? DEFAULT_PAGE_SIZE : parsePositiveInteger(query.limit)

  if (page === null || limit === null) {
    return {
      errors: [page === null ? 'page' : null, limit === null ? 'limit' : null]
        .filter((field): field is string => field !== null)
        .map((field) => ({
          field,
          message: notesText('api.validation.positiveInteger'),
          rule: 'positiveInteger',
        })),
    }
  }
  return { data: { page, limit: Math.min(limit, MAX_PAGE_SIZE) } }
}
