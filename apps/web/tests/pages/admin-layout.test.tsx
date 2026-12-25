import { beforeEach, describe, expect, it, vi } from 'vitest'
import AdminLayout from '@/app/admin/layout'

const { verifySession, loadMainAppDesign } = vi.hoisted(() => ({
  verifySession: vi.fn(),
  loadMainAppDesign: vi.fn(),
}))
vi.mock('@saas/config/main-app', () => ({ loadMainAppDesign }))
vi.mock('@/lib/server/auth', () => ({ verifySession }))
vi.mock('next/navigation', () => ({
  redirect: (url: string): never => {
    throw new Error(`redirect:${url}`)
  },
}))

describe('admin layout', () => {
  beforeEach(() => {
    verifySession.mockReset()
    loadMainAppDesign.mockReset().mockResolvedValue({})
  })

  it('shows the page to an administrator', async () => {
    verifySession.mockResolvedValue({ status: 'authenticated', user: { role: 'admin' } })
    const { props } = (await AdminLayout({ children: 'admin page' })) as React.ReactElement<{
      children: unknown
    }>
    expect(props.children).toBe('admin page')
  })

  it.each([
    [{ status: 'unauthenticated' }, 'redirect:/login'],
    [{ status: 'authenticated', user: { role: 'user' } }, 'redirect:/dashboard'],
    // An API outage is not a sign-out: the error page offers a retry
    [{ status: 'unavailable' }, 'Session verification is unavailable'],
  ])('refuses %j', async (session, outcome) => {
    verifySession.mockResolvedValue(session)
    await expect(AdminLayout({ children: 'admin page' })).rejects.toThrow(outcome)
  })

  it('sends a non-administrator to the home path of the design', async () => {
    loadMainAppDesign.mockResolvedValue({ homePath: '/app' })
    verifySession.mockResolvedValue({ status: 'authenticated', user: { role: 'user' } })
    await expect(AdminLayout({ children: 'admin page' })).rejects.toThrow('redirect:/app')
  })
})
