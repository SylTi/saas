/**
 * Documents that Tier C and main-app plugins serve at the site root (`wellKnown` in their manifest), such
 * as the OAuth metadata of the MCP plugin. When the web app and the API share the public
 * host, `/.well-known/...` reaches the web app: forward the declared names to the API.
 */

import { getRegisteredClientPluginIds, loadClientPluginManifest } from '@saas/config/plugins/client'
import { hasTierCFeatures } from '@saas/plugins-core'
import { getApiBaseUrl } from '@/lib/server/api-base-url'

const FORWARD_TIMEOUT_MS = 5000

async function isDeclared(name: string): Promise<boolean> {
  for (const pluginId of getRegisteredClientPluginIds()) {
    const manifest = await loadClientPluginManifest(pluginId)
    if (manifest?.wellKnown?.includes(name) && hasTierCFeatures(manifest.tier)) {
      return true
    }
  }
  return false
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ path: string[] }> }
): Promise<Response> {
  const { path } = await params
  if (!(await isDeclared(path[0]))) {
    return new Response(null, { status: 404 })
  }

  const target = `${getApiBaseUrl()}/.well-known/${path.map(encodeURIComponent).join('/')}`
  try {
    const answer = await fetch(target, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
    })
    return new Response(await answer.text(), {
      status: answer.status,
      headers: {
        'Content-Type': answer.headers.get('content-type') ?? 'application/json',
        'Cache-Control': answer.headers.get('cache-control') ?? 'no-store',
      },
    })
  } catch (error) {
    console.error('[well-known] The API did not answer:', error)
    return new Response(null, { status: 502 })
  }
}
