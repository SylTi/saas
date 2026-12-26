import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateMetadata } from '@/app/layout'

const { loadMainAppDesign } = vi.hoisted(() => ({ loadMainAppDesign: vi.fn() }))
vi.mock('@saas/config/main-app', () => ({ loadMainAppDesign }))

function designWith(tokens: Record<string, string>): { appTokens: () => Record<string, string> } {
  return { appTokens: () => tokens }
}

describe('root layout metadata icons', () => {
  beforeEach(() => {
    loadMainAppDesign.mockReset()
  })

  it('uses only the design favicon when the design gives one', async () => {
    loadMainAppDesign.mockResolvedValue(designWith({ faviconUrl: '/brand.png', logoUrl: '/logo.svg' }))
    expect((await generateMetadata()).icons).toEqual({ icon: '/brand.png' })
  })

  it('falls back to the design logo', async () => {
    loadMainAppDesign.mockResolvedValue(designWith({ logoUrl: '/logo.svg' }))
    expect((await generateMetadata()).icons).toEqual({ icon: '/logo.svg' })
  })

  it('uses the default favicon when the design gives no icon', async () => {
    loadMainAppDesign.mockResolvedValue(designWith({}))
    expect((await generateMetadata()).icons).toEqual({ icon: '/favicon.ico' })
  })

  it('uses the default favicon when the design cannot load', async () => {
    loadMainAppDesign.mockRejectedValue(new Error('no design'))
    expect((await generateMetadata()).icons).toEqual({ icon: '/favicon.ico' })
  })
})
