/**
 * Outbound HTTP Client
 *
 * Sends requests to URLs that tenants or users choose. The name is resolved once, every
 * address is checked, and the connection goes to those addresses. Redirects are not
 * followed, and time and response size are limited.
 */

import { once } from 'node:events'
import http, { type IncomingMessage, type RequestOptions } from 'node:http'
import https from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import { addAbortSignal } from 'node:stream'
import app from '@adonisjs/core/services/app'
import {
  OutboundRequestError,
  type PluginHttpRequestOptions,
  type PluginHttpResponse,
} from '@saas/plugins-core'
import { BlockedUrlError, resolvePublicAddresses } from '#services/url_validator'

const DEFAULT_TIMEOUT_MS = 10_000
const MAX_TIMEOUT_MS = 60_000
const DEFAULT_RESPONSE_BYTES = 1024 * 1024
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])

/**
 * FTP, SSH, Telnet, SMTP, Redis and Memcached. No webhook listens there, and a request body
 * could pass for their commands, or for spam sent from the address of this server.
 */
const REFUSED_PORTS = new Set(['21', '22', '23', '25', '465', '587', '6379', '11211'])

/** Reachable over http outside production, for a receiver on the developer's machine */
const LOOPBACK_ADDRESSES: ReadonlyMap<string, string[]> = new Map([
  ['localhost', ['127.0.0.1', '::1']],
  ['127.0.0.1', ['127.0.0.1']],
  ['[::1]', ['::1']],
])

/** Set by the HTTP client: a caller could use them to desynchronize the connection */
const RESERVED_HEADERS = [
  'connection',
  'content-length',
  'expect',
  'host',
  'keep-alive',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]

type CheckedTarget = { url: URL; addresses: string[] }

/**
 * Send a request to an external URL.
 *
 * @throws {OutboundRequestError} If there is no response: refused, timed out or failed
 */
export async function sendOutboundRequest(
  rawUrl: string,
  options: PluginHttpRequestOptions = {}
): Promise<PluginHttpResponse> {
  const url = parseUrl(rawUrl)
  const requestOptions = buildRequestOptions(options)
  const signal = AbortSignal.timeout(limit(options.timeoutMs, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS))

  try {
    const addresses = await Promise.race([resolveTarget(url), rejectOnAbort(signal)])
    const response = await connect({ url, addresses }, { ...requestOptions, signal }, options.body)
    addAbortSignal(signal, response)
    return await readResponse(
      response,
      limit(options.maxResponseBytes, DEFAULT_RESPONSE_BYTES, MAX_RESPONSE_BYTES)
    )
  } catch (error) {
    if (signal.aborted) {
      throw new OutboundRequestError('E_OUTBOUND_TIMEOUT', `Request to ${url.host} timed out`)
    }
    throw toOutboundError(error, url)
  }
}

/**
 * Check that a URL may be requested, without sending anything.
 *
 * @throws {OutboundRequestError} If it is refused or its name cannot be resolved
 */
export async function assertOutboundUrlAllowed(rawUrl: string): Promise<void> {
  const url = parseUrl(rawUrl)
  try {
    await resolveTarget(url)
  } catch (error) {
    throw toOutboundError(error, url)
  }
}

function refuse(message: string): OutboundRequestError {
  return new OutboundRequestError('E_OUTBOUND_REFUSED', message)
}

function toOutboundError(error: unknown, url: URL): OutboundRequestError {
  if (error instanceof BlockedUrlError) {
    // Its message can name the internal address, which the logs already have
    return refuse(`${url.hostname} is not a public address`)
  }
  const { code, message } = error as NodeJS.ErrnoException
  return new OutboundRequestError(
    'E_OUTBOUND_NETWORK',
    `Request to ${url.host} failed: ${code ?? message}`
  )
}

function parseUrl(rawUrl: string): URL {
  if (!URL.canParse(rawUrl)) {
    throw refuse('The URL is invalid')
  }
  const url = new URL(rawUrl)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw refuse(`The URL must use http or https, got ${url.protocol}`)
  }
  if (url.username || url.password) {
    throw refuse('The URL must not contain credentials')
  }
  if (REFUSED_PORTS.has(url.port)) {
    throw refuse(`The port ${url.port} is not allowed`)
  }
  return url
}

async function resolveTarget(url: URL): Promise<string[]> {
  const loopback = LOOPBACK_ADDRESSES.get(url.hostname)
  if (loopback && url.protocol === 'http:' && !app.inProduction) {
    return loopback
  }
  return resolvePublicAddresses(url.hostname)
}

function limit(value: number | undefined, fallback: number, max: number): number {
  return value !== undefined && value > 0 ? Math.min(Math.ceil(value), max) : fallback
}

async function rejectOnAbort(signal: AbortSignal): Promise<never> {
  await once(signal, 'abort')
  throw signal.reason
}

function buildRequestOptions(options: PluginHttpRequestOptions): RequestOptions {
  const method = options.method ?? 'GET'
  if (!METHODS.has(method)) {
    throw refuse(`The method ${method} is not supported`)
  }
  return { method, headers: buildHeaders(options.headers) }
}

function buildHeaders(input: Record<string, string> = {}): Record<string, string> {
  let headers: Headers
  try {
    headers = new Headers(input)
  } catch {
    throw refuse('A header name or value is invalid')
  }
  for (const name of RESERVED_HEADERS) {
    headers.delete(name)
  }
  // Compressed bodies are not decoded
  headers.set('accept-encoding', 'identity')
  return Object.fromEntries(headers)
}

/** Answers with the checked addresses, whatever the name resolves to by now. */
function pinnedLookup(addresses: string[]): LookupFunction {
  const entries = addresses.map((address) => ({ address, family: isIP(address) }))
  return (_hostname, options, callback) => {
    // Asynchronous like dns.lookup: the socket has no error listener yet
    setImmediate(() => {
      if (options.all) {
        callback(null, entries)
      } else {
        callback(null, entries[0].address, entries[0].family)
      }
    })
  }
}

function connect(
  { url, addresses }: CheckedTarget,
  options: RequestOptions,
  body: string | Uint8Array | undefined
): Promise<IncomingMessage> {
  const client = url.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const request = client.request(url, {
      ...options,
      lookup: pinnedLookup(addresses),
      // A new connection every time. The shared agent could go through a proxy, which
      // would resolve the name itself.
      agent: false,
    })
    if (body !== undefined) {
      // Node only frames the body of some methods. The receiver of an unframed body could
      // read it as a second request.
      request.setHeader('content-length', Buffer.byteLength(body))
    }
    request.on('response', resolve)
    request.on('error', reject)
    request.on('close', () => reject(new Error('the connection was closed')))
    request.end(body)
  })
}

async function readResponse(
  response: IncomingMessage,
  maxBytes: number
): Promise<PluginHttpResponse> {
  const status = response.statusCode ?? 0
  const { body, truncated } = await readBody(response, maxBytes)
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: Object.fromEntries(
      Object.entries(response.headersDistinct).map(([name, values = []]) => [
        name,
        values.join(', '),
      ])
    ),
    body,
    truncated,
  }
}

async function readBody(
  response: IncomingMessage,
  maxBytes: number
): Promise<{ body: string; truncated: boolean }> {
  const chunks: Buffer[] = []
  let size = 0
  let truncated = false

  for await (const chunk of response as AsyncIterable<Buffer>) {
    if (size + chunk.length > maxBytes) {
      chunks.push(chunk.subarray(0, maxBytes - size))
      truncated = true
      // Leaving the loop closes the connection
      break
    }
    chunks.push(chunk)
    size += chunk.length
  }

  return { body: Buffer.concat(chunks).toString('utf8'), truncated }
}
