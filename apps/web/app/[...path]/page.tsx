/**
 * Main-app public pages at the site root (e.g. /pricing, /legal), served
 * without login. Only the paths listed in the design's `publicPages` render;
 * host routes take precedence over this catch-all.
 */

import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import {
  getMainAppPublicPageMetadata,
  matchMainAppPublicPage,
} from '@/lib/server/main-app-public-pages'

interface MainAppPublicPageProps {
  params: Promise<{
    path: string[]
  }>
}

async function getPathname(params: MainAppPublicPageProps['params']): Promise<string> {
  const { path } = await params
  return `/${path.join('/')}`
}

export async function generateMetadata({ params }: MainAppPublicPageProps): Promise<Metadata> {
  return getMainAppPublicPageMetadata(await getPathname(params))
}

export default async function MainAppPublicPage({
  params,
}: MainAppPublicPageProps): Promise<React.ReactElement> {
  const page = await matchMainAppPublicPage(await getPathname(params))
  if (!page) {
    notFound()
  }

  const Page = page.component
  return <Page />
}
