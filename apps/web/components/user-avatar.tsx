import { Avatar, AvatarFallback, AvatarImage } from '@saas/ui/avatar'
import type { UserDTO } from '@saas/shared'

interface UserAvatarProps {
  user: Pick<UserDTO, 'fullName' | 'email' | 'avatarUrl'>
  className: string
  fallbackClassName?: string
}

/** The picture of a user, or their initials without one. */
export function UserAvatar({ user, className, fallbackClassName }: UserAvatarProps): React.ReactElement {
  const initials = user.fullName
    ? user.fullName
        .split(' ')
        .map((n: string) => n[0])
        .join('')
        .toUpperCase()
        .slice(0, 2)
    : user.email[0].toUpperCase()

  return (
    <Avatar className={className}>
      <AvatarImage src={user.avatarUrl || undefined} alt={user.fullName || user.email} />
      <AvatarFallback className={fallbackClassName}>{initials}</AvatarFallback>
    </Avatar>
  )
}
