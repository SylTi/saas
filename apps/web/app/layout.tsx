import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { cache } from 'react'
import '@fontsource/geist'
import '@fontsource/geist-mono'
import './globals.css'
import type { UserDTO } from '@saas/shared'
import { Providers } from '@/components/providers'
import { Toaster } from '@/components/ui/sonner'
import { verifyUserCookie } from '@/lib/cookie-signing'
import { type Theme, THEME_COOKIE_NAME, DEFAULT_THEME } from '@/lib/theme-config'
import {
  getAppDefaultLocale,
  getPluginTranslationOverrides,
  getServerLocale,
  getSkeletonTranslationOverrides,
} from '@/lib/i18n/server'
import { isSafeMode } from '@/lib/server/safe-mode'
import { getMainAppPublicPaths } from '@/lib/server/main-app-public-paths'
import { getHomePath } from '@/lib/server/home-path'
import { loadPageChromePaths } from '@/lib/server/page-chrome'
import { loadMainAppDesign } from '@saas/config/main-app'

type AppBranding = {
  title: string
  description: string
  icons?: Metadata['icons']
}

const DEFAULT_METADATA: AppBranding = {
  title: 'SaaS App',
  description: 'A modern SaaS application',
  // Served from public/, not app/: an app/favicon.ico would add its own icon link next to the design's
  icons: { icon: '/favicon.ico' },
}

/**
 * Generate metadata from main-app plugin design.
 * Falls back to defaults if design doesn't provide branding.
 */
const getAppBranding = cache(async (): Promise<AppBranding> => {
  try {
    const design = await loadMainAppDesign()
    const tokens = design.appTokens()
    const iconUrl = tokens.faviconUrl ?? tokens.logoUrl
    return {
      title: tokens.appName ?? DEFAULT_METADATA.title,
      description: tokens.appDescription ?? DEFAULT_METADATA.description,
      icons: iconUrl ? { icon: iconUrl } : DEFAULT_METADATA.icons,
    }
  } catch {
    // If design fails, use safe defaults
    return DEFAULT_METADATA
  }
})

export async function generateMetadata(): Promise<Metadata> {
  // The persistent document title follows the active route, even across late server actions.
  const { description, icons } = await getAppBranding()
  return { description, icons }
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>): Promise<React.ReactElement> {
  const { title } = await getAppBranding()
  const mainAppPublicPaths = await getMainAppPublicPaths()
  const homePath = await getHomePath()
  const cookieStore = await cookies()
  const userInfoCookie = cookieStore.get('user-info')
  const themeCookie = cookieStore.get(THEME_COOKIE_NAME)

  let hasVerifiedUserCookie = false
  let initialUserRole: UserDTO['role'] | null = null
  const serverSafeMode = isSafeMode()

  // Parse theme from cookie (validate it's a valid Theme value)
  const initialTheme: Theme = (themeCookie?.value === 'light' || themeCookie?.value === 'dark')
    ? themeCookie.value
    : DEFAULT_THEME
  const initialLocale = await getServerLocale()
  const defaultLocale = await getAppDefaultLocale()
  const skeletonTranslations = await getSkeletonTranslationOverrides()
  const pluginTranslations = await getPluginTranslationOverrides()
  const { fullPagePaths, headerlessPaths } = await loadPageChromePaths()

  if (userInfoCookie?.value) {
    const userInfo = await verifyUserCookie(userInfoCookie.value)
    if (userInfo?.role) {
      initialUserRole = userInfo.role as UserDTO['role']
      hasVerifiedUserCookie = true
    }
  }

  return (
    <html lang={initialLocale} className={initialTheme === 'dark' ? 'dark' : ''}>
      <body className="antialiased">
        <Providers
          siteTitle={title}
          mainAppPublicPaths={mainAppPublicPaths}
          homePath={homePath}
          initialHasUserInfoCookie={hasVerifiedUserCookie}
          initialUserRole={initialUserRole}
          initialLocale={initialLocale}
          defaultLocale={defaultLocale}
          skeletonTranslations={skeletonTranslations}
          pluginTranslations={pluginTranslations}
          serverSafeMode={serverSafeMode}
          initialTheme={initialTheme}
          fullPagePaths={fullPagePaths}
          headerlessPaths={headerlessPaths}
        >
          {/* Header is rendered inside Providers (needs context) but outside ShellWrapper */}
          {/* Only page content goes through ShellWrapper for area-specific layouts */}
          {children}
        </Providers>
        {/* Toaster is outside Providers - not affected by shell layout or context */}
        <Toaster />
      </body>
    </html>
  )
}
