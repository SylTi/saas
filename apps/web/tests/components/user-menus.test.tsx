import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ProfilePage from '@/app/profile/page'
import { DynamicUserMenu } from '@/components/nav/dynamic-user-menu'
import { UserMenu } from '@/components/user-menu'

const { auth, router } = vi.hoisted(() => ({
  auth: { user: null as Record<string, unknown> | null, logout: vi.fn() },
  router: { push: vi.fn() },
}))

vi.mock('next/navigation', () => ({ useRouter: () => router }))
vi.mock('@/contexts/auth-context', () => ({ useAuth: () => auth }))
vi.mock('@/contexts/i18n-context', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

const logoutItem = { id: 'core.logout', label: 'user.logout', href: '#', order: 1 }
const Dynamic = (): React.ReactElement => (
  <DynamicUserMenu sections={[{ id: 'core.account', label: 'Account', order: 1, items: [logoutItem] }]} />
)

function signIn(fullName: string | null): void {
  auth.user = { email: 'zoe@example.com', fullName, effectiveSubscriptionTier: { level: 0 } }
}

describe.each([
  ['user menu', UserMenu],
  ['dynamic user menu', Dynamic],
  ['profile page', ProfilePage],
])('avatar of the %s', (_, Component) => {
  it.each([
    ['Ann Marie Lee', 'AM'],
    ['madonna', 'M'],
    [null, 'Z'],
  ])('shows the initials of %s as %s', (fullName, initials) => {
    signIn(fullName)
    render(<Component />)
    expect(screen.getByText(initials)).toBeInTheDocument()
  })
})

describe.each([
  ['user menu', UserMenu],
  ['dynamic user menu', Dynamic],
])('%s', (_, Menu) => {
  beforeEach(() => vi.resetAllMocks())

  it.each([
    ['Ann Lee', 'Ann Lee'],
    [null, 'user.defaultName'],
  ])('names the account of %s and logs out', async (fullName, name) => {
    signIn(fullName)
    render(<Menu />)
    await userEvent.click(screen.getByTestId('user-menu'))
    expect(screen.getByText(name)).toBeInTheDocument()
    expect(screen.getByText('zoe@example.com')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('menuitem', { name: 'user.logout' }))
    expect(auth.logout).toHaveBeenCalledTimes(1)
    expect(router.push).toHaveBeenCalledWith('/login')
  })
})
