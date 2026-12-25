'use client'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@saas/ui/dropdown-menu'
import { UserAvatar } from '@/components/user-avatar'
import { useI18n } from '@/contexts/i18n-context'
import type { UserDTO } from '@saas/shared'

interface UserMenuFrameProps {
  user: UserDTO
  /** The menu items, below the name of the account */
  children: React.ReactNode
}

/** The avatar button of the header and the menu it opens. */
export function UserMenuFrame({ user, children }: UserMenuFrameProps): React.ReactElement {
  const { t } = useI18n('skeleton')

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          data-testid="user-menu"
          className="flex cursor-pointer items-center gap-2 rounded-full focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
        >
          <UserAvatar user={user} className="h-8 w-8" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>
          <div className="flex flex-col space-y-1">
            <p className="text-sm font-medium leading-none">
              {user.fullName || t('user.defaultName')}
            </p>
            <p className="text-xs leading-none text-muted-foreground">
              {user.email}
            </p>
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
