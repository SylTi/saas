'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { cn } from '@saas/ui/utils'
import type { NavItemWithIcon } from '@/lib/nav/types'

/**
 * Props for NavItem component.
 */
export interface NavItemProps {
  item: NavItemWithIcon

  /** Additional class names */
  className?: string

  /** Variant for different nav contexts */
  variant?: 'header' | 'sidebar' | 'dropdown'

  /** Optional click handler (e.g., to close parent dropdown) */
  onClick?: () => void
}

const baseClasses = 'flex items-center gap-2 text-sm font-medium transition-colors'

const variantClasses = {
  header: 'px-3 py-2 rounded-md',
  sidebar: 'w-full px-3 py-2 rounded-md',
  dropdown: 'w-full px-2 py-1.5 rounded-sm',
}

/**
 * Navigation item component.
 */
export function NavItem({ item, className, variant = 'header', onClick }: NavItemProps): React.ReactElement {
  const pathname = usePathname()
  const isActive = pathname === item.href
  const isPageLink = !item.onClick && !item.external

  const Icon = item.icon
  const content = (
    <>
      {Icon && <Icon className={isPageLink && variant === 'sidebar' ? 'h-5 w-5' : 'h-4 w-4'} />}
      <span>{item.label}</span>
      {item.badge && (
        <span className="ml-auto text-xs bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded">
          {item.badge}
        </span>
      )}
    </>
  )

  // If onClick handler is defined, use button
  if (item.onClick) {
    return (
      <button
        type="button"
        onClick={() => {
          item.onClick?.()
          onClick?.()
        }}
        className={cn(
          baseClasses,
          variantClasses[variant],
          'hover:bg-gray-100',
          variant === 'dropdown' && 'text-left',
          className
        )}
      >
        {content}
      </button>
    )
  }

  // External links
  if (item.external) {
    return (
      <a
        href={item.href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={onClick}
        className={cn(baseClasses, variantClasses[variant], 'hover:bg-gray-100', className)}
      >
        {content}
      </a>
    )
  }

  // Internal links
  return (
    <Link
      href={item.href}
      onClick={onClick}
      className={cn(
        baseClasses,
        variantClasses[variant],
        variant === 'dropdown'
          ? isActive ? 'bg-gray-100' : 'hover:bg-gray-100'
          : isActive ? 'bg-blue-50 text-blue-700' : 'hover:bg-gray-100 text-gray-700',
        className
      )}
    >
      {content}
    </Link>
  )
}
