import type { Metadata } from 'next'
import type { ReactNode } from 'react'

// The login page renders a live, localized title. Clear the inherited site title.
export const metadata: Metadata = { title: null }

export default function LoginLayout({ children }: { children: ReactNode }): ReactNode {
  return children
}
