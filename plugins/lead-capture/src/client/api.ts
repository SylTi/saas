/**
 * Lead Capture Plugin - Admin API Client
 *
 * Self-contained, like the API clients of the other plugins.
 */

import type { AdminLead, LeadFilter } from '../contract'

export type { AdminLead } from '../contract'

const ADMIN = '/api/v1/apps/lead-capture/admin/leads'

export interface LeadPage {
  leads: AdminLead[]
  total: number
  toDeleteCount: number
  page: number
  perPage: number
  retentionDays: number
}

export interface LeadQuery {
  search: string
  filter: LeadFilter
  page: number
}

/** An answer other than 2xx */
export class LeadCaptureApiError extends Error {
  readonly status: number

  constructor(status: number) {
    super(`Request failed with status ${status}`)
    this.name = 'LeadCaptureApiError'
    this.status = status
  }
}

function getApiUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL
  if (configured && configured.trim().length > 0) {
    return configured.trim()
  }
  return process.env.NODE_ENV === 'production' ? '' : 'http://localhost:3333'
}

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]+)`))
  return match ? decodeURIComponent(match[1]) : null
}

async function ensureXsrfToken(): Promise<string | null> {
  const existing = readCookie('XSRF-TOKEN')
  if (existing) return existing
  try {
    await fetch(`${getApiUrl()}/api/v1/auth/me`, { credentials: 'include' })
  } catch {
    // Best effort: the request below reports the failure
  }
  return readCookie('XSRF-TOKEN')
}

function queryString({ search, filter, page }: LeadQuery): string {
  const params = new URLSearchParams({ filter, page: String(page) })
  if (search.trim()) params.set('search', search.trim())
  return params.toString()
}

async function send(method: 'GET' | 'DELETE', endpoint: string): Promise<Response> {
  const xsrfToken = method === 'GET' ? null : await ensureXsrfToken()
  const response = await fetch(`${getApiUrl()}${endpoint}`, {
    method,
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      ...(xsrfToken ? { 'X-XSRF-TOKEN': xsrfToken } : {}),
    },
  })
  if (!response.ok) {
    throw new LeadCaptureApiError(response.status)
  }
  return response
}

export const leadCaptureApi = {
  async list(query: LeadQuery): Promise<LeadPage> {
    const response = await send('GET', `${ADMIN}?${queryString(query)}`)
    const body = (await response.json()) as { data: LeadPage }
    return body.data
  },

  /** The CSV of every lead that matches the search and the filter */
  async exportCsv(query: LeadQuery): Promise<Blob> {
    const response = await send('GET', `${ADMIN}/export?${queryString(query)}`)
    return response.blob()
  },

  async remove(id: string): Promise<void> {
    await send('DELETE', `${ADMIN}/${encodeURIComponent(id)}`)
  },
}
