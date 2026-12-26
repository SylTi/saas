/**
 * Main-app public pages at the site root (e.g. /pricing, /legal), served
 * without login. Only the paths listed in the design's `publicPages` render;
 * host routes take precedence over this catch-all.
 *
 * Also the connect page of the OAuth sign-in (`oauthConnectPath`), which the
 * proxy only serves with a session.
 */

import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import {
  getMainAppPublicPageMetadata,
  matchMainAppPublicPage,
} from '@/lib/server/main-app-public-pages'
import { matchOAuthConnectPage } from '@/lib/server/oauth-connect-page'

interface MainAppPublicPageProps {
  params: Promise<{
    path: string[]
  }>
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}

async function getPathname(params: MainAppPublicPageProps['params']): Promise<string> {
  const { path } = await params
  return `/${path.join('/')}`
}

/** The first value of each query parameter */
function toQuery(searchParams: Record<string, string | string[] | undefined>): Record<string, string> {
  const query: Record<string, string> = {}
  for (const [name, value] of Object.entries(searchParams)) {
    const first = Array.isArray(value) ? value[0] : value
    if (typeof first === 'string') {
      query[name] = first
    }
  }
  return query
}

export async function generateMetadata({ params }: MainAppPublicPageProps): Promise<Metadata> {
  const pathname = await getPathname(params)
  if (await matchOAuthConnectPage(pathname)) {
    return { robots: { index: false, follow: false } }
  }
  return getMainAppPublicPageMetadata(pathname)
}

export default async function MainAppPublicPage({
  params,
  searchParams,
}: MainAppPublicPageProps): Promise<React.ReactElement> {
  const pathname = await getPathname(params)
  const ConnectPage = await matchOAuthConnectPage(pathname)
  if (ConnectPage) {
    return <ConnectPage query={toQuery((await searchParams) ?? {})} />
  }

  const page = await matchMainAppPublicPage(pathname)
  if (!page) {
    notFound()
  }

  const Page = page.component
  return <Page />
}
