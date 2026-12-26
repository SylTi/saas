import { act, render, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { I18nProvider, useI18n } from '@/contexts/i18n-context'

let release: () => void = () => {}
const loaded = new Promise<void>((resolve) => {
  release = resolve
})

vi.mock('@saas/config/plugins/client', () => ({
  clientPluginLoaders: {
    late: async () => {
      await loaded
      return { translations: { en: { title: 'Late title' } } }
    },
  },
}))

describe('useI18n', () => {
  it("keeps a loaded namespace's translator when another catalogue arrives", async () => {
    const skeleton: unknown[] = []
    const late: string[] = []
    function Probe(): null {
      skeleton.push(useI18n().t)
      late.push(useI18n('late').t('title', undefined, 'pending'))
      return null
    }
    render(
      <I18nProvider initialLocale={navigator.language}>
        <Probe />
      </I18nProvider>
    )
    await act(async () => release())
    await waitFor(() => expect(late.at(-1)).toBe('Late title'))
    expect(new Set(skeleton).size).toBe(1)
  })
})
