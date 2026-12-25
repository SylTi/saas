import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NavItem } from '@/components/nav/nav-item'
import type { NavItemWithIcon } from '@/lib/nav/types'

const { path } = vi.hoisted(() => ({ path: { current: '/' } }))
vi.mock('next/navigation', () => ({ usePathname: () => path.current }))

const base = 'flex items-center gap-2 text-sm font-medium transition-colors'
const action = vi.fn()
const item: NavItemWithIcon = { id: 'notes', label: 'Notes', href: '/notes', order: 1, badge: '3' }

describe('NavItem', () => {
  beforeEach(() => {
    path.current = '/'
    action.mockReset()
  })

  it.each([
    ['header', 'px-3 py-2 rounded-md hover:bg-gray-100', ''],
    ['sidebar', 'w-full px-3 py-2 rounded-md hover:bg-gray-100', ''],
    ['dropdown', 'w-full px-2 py-1.5 rounded-sm hover:bg-gray-100', 'text-left'],
  ] as const)('styles actions and external links in a %s', (variant, classes, buttonClasses) => {
    render(
      <>
        <NavItem item={{ ...item, external: true }} variant={variant} />
        <NavItem item={{ ...item, onClick: action }} variant={variant} />
      </>
    )
    const link = screen.getByRole('link', { name: 'Notes 3' })
    expect(link).toHaveClass(`${base} ${classes}`, { exact: true })
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByRole('button', { name: 'Notes 3' })).toHaveClass(
      `${base} ${classes} ${buttonClasses}`,
      { exact: true }
    )
  })

  it.each([
    ['header', '/notes', 'px-3 py-2 rounded-md bg-blue-50 text-blue-700'],
    ['header', '/', 'px-3 py-2 rounded-md hover:bg-gray-100 text-gray-700'],
    ['sidebar', '/notes', 'w-full px-3 py-2 rounded-md bg-blue-50 text-blue-700'],
    ['sidebar', '/', 'w-full px-3 py-2 rounded-md hover:bg-gray-100 text-gray-700'],
    ['dropdown', '/notes', 'w-full px-2 py-1.5 rounded-sm bg-gray-100'],
    ['dropdown', '/', 'w-full px-2 py-1.5 rounded-sm hover:bg-gray-100'],
  ] as const)('styles a page link in a %s on %s', (variant, current, classes) => {
    path.current = current
    render(<NavItem item={item} variant={variant} />)
    expect(screen.getByRole('link', { name: 'Notes 3' })).toHaveClass(`${base} ${classes}`, { exact: true })
  })

  it('runs its action, then tells its parent', () => {
    const onClick = vi.fn()
    render(<NavItem item={{ ...item, onClick: action }} onClick={onClick} />)
    fireEvent.click(screen.getByRole('button'))
    expect(action.mock.invocationCallOrder[0]).toBeLessThan(onClick.mock.invocationCallOrder[0])
  })
})
