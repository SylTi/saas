/**
 * React-specific navigation types for the frontend.
 * The shared navigation types come from @saas/plugins-core.
 */

import type { LucideIcon } from 'lucide-react'
import type { NavLabelKey } from '@saas/plugins-core'

/**
 * React-specific NavItem with icon component.
 */
export interface NavItemWithIcon {
  id: string
  label: string
  labelKey?: NavLabelKey
  href: string
  icon?: LucideIcon
  order?: number
  requiredPermission?: string
  external?: boolean
  badge?: string
  active?: boolean
  onClick?: () => void | Promise<void>
}

/**
 * React-specific NavSection with icon components.
 */
export interface NavSectionWithIcons {
  id: string
  /** Section display label (required per spec) */
  label?: string
  labelKey?: NavLabelKey
  /** @deprecated Use label instead. Kept for backwards compatibility. */
  title?: string
  order?: number
  requiredPermission?: string
  collapsible?: boolean
  defaultCollapsed?: boolean
  items: NavItemWithIcon[]
}

/**
 * React-specific NavModel with icon components.
 */
export interface NavModelWithIcons {
  main: NavSectionWithIcons[]
  admin: NavSectionWithIcons[]
  userMenu: NavSectionWithIcons[]
}
