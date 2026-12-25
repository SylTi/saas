import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginTranslations } from '@saas/plugins-core'
import { I18nProvider, useI18n } from '@/contexts/i18n-context'

const { request, loadMainAppDesign } = vi.hoisted(() => ({
  request: { locale: 'en' },
  loadMainAppDesign: vi.fn(),
}))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: request.locale }) }),
  headers: async () => ({ get: () => null }),
}))
vi.mock('@saas/config/main-app', () => ({ loadMainAppDesign }))

const overrides: PluginTranslations = { en: { 'user.team': 'Workspace' } }

function Labels(): React.ReactElement {
  const { t } = useI18n('skeleton')
  return <>{`${t('user.team')}|${t('user.profile')}`}</>
}

function renderClient(locale: string, skeletonTranslations?: PluginTranslations): string {
  return renderToStaticMarkup(
    <I18nProvider initialLocale={locale} skeletonTranslations={skeletonTranslations}>
      <Labels />
    </I18nProvider>
  )
}

async function renderServer(locale: string): Promise<string> {
  vi.resetModules()
  request.locale = locale
  const { getServerI18n } = await import('@/lib/i18n/server')
  const { t } = await getServerI18n('skeleton')
  return `${t('user.team')}|${t('user.profile')}`
}

describe('skeleton translation overrides', () => {
  beforeEach(() => {
    loadMainAppDesign.mockResolvedValue({ skeletonTranslations: overrides })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.each([
    ['en', 'Workspace|Profile'],
    ['fr', 'Équipe|Profil'],
  ])('replace only the overridden keys of %s on the server and the client', async (locale, expected) => {
    await expect(renderServer(locale)).resolves.toBe(expected)
    expect(renderClient(locale, overrides)).toBe(expected)
  })

  it('renders the core text on the client without overrides', () => {
    expect(renderClient('en')).toBe('Team|Profile')
  })

  it('ignores the overrides in safe mode', async () => {
    vi.stubEnv('SAFE_MODE', '1')
    await expect(renderServer('en')).resolves.toBe('Team|Profile')
    const { getSkeletonTranslationOverrides } = await import('@/lib/i18n/server')
    await expect(getSkeletonTranslationOverrides()).resolves.toBeUndefined()
  })

  it('renders the core text when the design fails to load', async () => {
    loadMainAppDesign.mockRejectedValue(new Error('broken design'))
    await expect(renderServer('en')).resolves.toBe('Team|Profile')
  })
})
