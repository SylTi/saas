import type { McpRestRequest, McpRouteKey } from '../contract.js'

/** What one REST route answered: its status and its body, parsed when it is JSON */
export interface RestResult {
  status: number
  body: unknown
}

/**
 * Calls one route of the OAuth kind as the token's user, with the same `Authorization` header,
 * over the API's own HTTP server. The route keeps every rule: role, tenant, validation.
 */
export type RestCaller = (route: McpRouteKey, request: McpRestRequest) => Promise<RestResult>

/** A route parameter the tool left out */
export class MissingRouteParamError extends Error {
  constructor(readonly param: string) {
    super(`Missing argument for the route parameter ":${param}"`)
    this.name = 'MissingRouteParamError'
  }
}

/** The address at which this process reaches its own HTTP server listening on `host` */
export function loopbackOrigin(host: string, port: number): string {
  const address = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host
  return `http://${address.includes(':') ? `[${address}]` : address}:${port}`
}

/** The path of a route pattern with its `:name` parameters filled in */
export function fillPattern(pattern: string, params: McpRestRequest['params'] = {}): string {
  return pattern.replace(/:(\w+)/g, (_, name: string) => {
    const value = params[name]
    if (value === undefined || value === null || value === '') {
      throw new MissingRouteParamError(name)
    }
    return encodeURIComponent(String(value))
  })
}

function parseBody(text: string): unknown {
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/**
 * Calls the routes over the API's own HTTP server (its `HOST` and `PORT`) with the MCP
 * request's `Authorization`.
 */
export function restCaller(authorization: string): RestCaller {
  const origin = loopbackOrigin(process.env.HOST ?? '127.0.0.1', Number(process.env.PORT ?? 3333))
  return async (route, { params, query = {}, body }) => {
    const separator = route.indexOf(' ')
    const method = route.slice(0, separator)
    const path = fillPattern(route.slice(separator + 1), params)
    const search = new URLSearchParams(
      Object.entries(query).map(([name, value]): [string, string] => [name, String(value)])
    ).toString()
    const response = await fetch(origin + path + (search && `?${search}`), {
      method,
      headers: {
        Authorization: authorization,
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: response.status, body: parseBody(await response.text()) }
  }
}
